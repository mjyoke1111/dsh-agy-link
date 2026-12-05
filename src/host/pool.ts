import { homedir } from 'node:os'
import { join } from 'node:path'
import { macFileAuthOnly, stateDir } from '../common/config.ts'
import {
  accountHasArgon, argonSharesGoogleGroup, baseModelSlug, resolveFamilyPinnedId, sharedArgonPeerFamily,
  type AccountPlanTier, type AccountPlanTierSource, type AccountPoolData, type FamilyQuotaInfo,
  type ManagedAccount, type ModelFamily, type QuotaUnavailableState,
} from '../common/pool-types.ts'
import { accountCanServeModel } from './model-support.ts'
import { defaultPoolDir } from '../domain/accounts/paths.ts'
import { PoolAdmin } from '../domain/accounts/admin.ts'
import { earliestAvailableCountdown, earliestResetCountdown, sweepOldAgyLogs } from '../domain/accounts/countdown.ts'
import { PoolStore } from '../domain/accounts/store.ts'
import { reconcileCooldownsFromQuota } from '../domain/accounts/cooldown-reconcile.ts'
import { freshlyExhaustedFamilies } from '../domain/accounts/quota-exhaustion.ts'
import {
  LOW_QUOTA_5H, LOW_QUOTA_WEEKLY, explainIneligibility, findPinnedCandidate, isAccountEligible,
  isModelQuotaClear, orderByExpiry, pickEligibleAccount, resolveEligibleActiveAccountId,
  type AccountIneligibilityReason,
} from '../domain/accounts/selection.ts'
import { QUOTA_FAMILIES } from '../common/quota-bench.ts'
import { resolveAccountPlanTier } from '../common/plan-tier.ts'
import { detectSystemProxy } from './wincred.ts'
import { ensureIsolatedKeychain } from './runner.ts'

export { defaultPoolDir } from '../domain/accounts/paths.ts'
export { LOW_QUOTA_5H, LOW_QUOTA_WEEKLY }
export type { AccountIneligibilityReason }

type CatalogLike = { get(accountId?: string): { models?: readonly { id: string }[]; source?: string }; getAccountCatalog?(accountId?: string): { models?: readonly { id: string }[]; source?: string } | undefined }

export class AccountPoolManager {
  private data: AccountPoolData
  private readonly baseDir: string
  private readonly store: PoolStore
  private readonly admin: PoolAdmin
  private readonly authStrikes = new Map<string, number>()
  private readonly unsupportedModels = new Map<string, Map<string, number>>()
  private catalog?: CatalogLike
  recoveredFromLastGood = false
  onAccountSwitch?: (accountId: string, family?: ModelFamily) => void
  onAccountRemoved?: (accountId: string) => void
  onQuotaUpdated?: (account: ManagedAccount) => void

  setCatalog(catalog: CatalogLike): void { this.catalog = catalog }
  get dir(): string { return this.baseDir }

  constructor(baseDir = defaultPoolDir()) {
    this.baseDir = baseDir
    this.store = new PoolStore(baseDir)
    const loaded = this.store.load()
    this.recoveredFromLastGood = loaded.recoveredFromLastGood
    this.data = this.store.normalizeLegacyPrimary(this.store.bootstrapDefaultAccount(loaded.data, detectSystemProxy, { firstRun: loaded.firstRun }))
    this.store.snapshot(this.data)
    for (const acc of this.data.accounts) this.store.markKnown(acc.id)
    this.admin = new PoolAdmin({
      baseDir, authStrikes: this.authStrikes, getData: () => this.data, persist: () => this.persist(),
      markKnown: (id) => this.store.markKnown(id), ensureIsolatedKeychain, pool: this,
      selectAccount: (family, model) => this.selectAccount(family, model),
    })
    if (macFileAuthOnly()) for (const a of this.data.accounts) if (a.systemHome && a.enabled) this.admin.setAccountEnabled(a.id, false)
    this.admin.dropModelScopedCooldowns()
  }

  catalogForAccount(id: string): { models?: readonly { id: string }[]; source?: string } | undefined {
    return !this.catalog ? undefined : typeof this.catalog.getAccountCatalog === 'function' ? this.catalog.getAccountCatalog(id) : this.catalog.get(id)
  }
  isModelSupported(acc: ManagedAccount, model: string): boolean {
    return accountCanServeModel(acc, model, { unsupportedModels: this.unsupportedModels, catalogFor: (id) => this.catalogForAccount(id), pool: this })
  }
  markModelUnsupported(accountId: string, model: string): void {
    let learned = this.unsupportedModels.get(accountId)
    if (!learned) { learned = new Map(); this.unsupportedModels.set(accountId, learned) }
    learned.set(baseModelSlug(model), Date.now())
  }
  private persist(): void { this.data = this.store.persist(this.data) }

  getPoolData(defaultProxy?: string): Readonly<AccountPoolData> {
    const sysProxy = defaultProxy || detectSystemProxy(), now = Date.now()
    const resolvedActiveAccountIds: Partial<Record<ModelFamily, string>> = {}
    for (const fam of QUOTA_FAMILIES) {
      const r = resolveEligibleActiveAccountId(this.data.accounts, this.data.activeAccountIds, fam, this, now)
      if (r) resolvedActiveAccountIds[fam] = r
    }
    return { ...this.data, resolvedActiveAccountIds, activeAccountId: this.getActiveAccountId('google'), ...(sysProxy ? { systemProxy: sysProxy } : {}) }
  }

  getAccounts(): readonly ManagedAccount[] { return this.data.accounts }
  getAccount(id: string): ManagedAccount | undefined { return this.data.accounts.find((a) => a.id === id) }
  createStagingSlot(): { id: string; dir: string } { return this.admin.createStagingSlot() }
  commitStagingAccount(id: string, dir: string, alias?: string, email?: string, proxyUrl?: string): ManagedAccount { return this.admin.commitStagingAccount(id, dir, alias, email, proxyUrl) }
  cleanupStagingSlot(dir: string): void { this.admin.cleanupStagingSlot(dir) }
  sweepStaleStaging(): number { return this.admin.sweepStaleStaging() }
  sweepOldLogs(maxDays = 7): number { return sweepOldAgyLogs(this.data.accounts, homedir(), maxDays, Date.now(), [join(stateDir(), 'logs')]) }
  createAccountSlot(alias?: string): ManagedAccount { return this.admin.createAccountSlot(alias) }
  ensurePrimaryAccount(proxyUrl?: string, alias?: string): ManagedAccount { return this.admin.ensurePrimaryAccount(proxyUrl || detectSystemProxy(), alias) }
  setAccountProxy(id: string, proxyUrl?: string): boolean { return this.admin.setAccountProxy(id, proxyUrl) }
  setAccountAlias(id: string, alias: string): boolean { return this.admin.setAccountAlias(id, alias) }
  setAccountPlanTier(id: string, tier: AccountPlanTier | undefined, source?: AccountPlanTierSource): boolean { return this.admin.setAccountPlanTier(id, tier, source) }
  setPlanTierOverride(id: string, tier: AccountPlanTier | undefined): boolean { return this.admin.setPlanTierOverride(id, tier) }
  markAccountActive(id: string, family: ModelFamily = 'google'): void { this.admin.markAccountActive(id, family) }
  markAuthRequired(id: string, reason?: string): void { this.admin.markAuthRequired(id, reason) }
  noteAuthFailure(id: string, reason?: string): boolean { return this.admin.noteAuthFailure(id, reason) }
  resetAccountIdentity(id: string, newEmail: string, resetAlias = false): void { this.admin.resetAccountIdentity(id, newEmail, resetAlias) }
  clearAuthRequired(id: string, force = false): void { this.admin.clearAuthRequired(id, force) }
  noteAuthReverifyAttempt(id: string): void { this.admin.noteAuthReverifyAttempt(id) }
  healAuthFlagsFromQuota(): string[] { return this.admin.healAuthFlagsFromQuota() }
  clearAccountEmail(id: string): void { this.admin.clearAccountEmail(id) }
  setMode(_mode: 'sequential' = 'sequential'): void { this.admin.setMode('sequential') }
  accountHasArgon(acc: ManagedAccount): boolean { return accountHasArgon(acc, this, this.catalogForAccount(acc.id)) }
  explainIneligibility(acc: ManagedAccount, family: ModelFamily, now = Date.now(), model?: string): AccountIneligibilityReason | null { return explainIneligibility(acc, family, now, this, model) }
  isAccountEligible(acc: ManagedAccount, family: ModelFamily, now = Date.now()): boolean { return isAccountEligible(acc, family, now, this) }
  isAccountEligibleForModel(acc: ManagedAccount, family: ModelFamily, model?: string, now = Date.now()): boolean { return this.explainIneligibility(acc, family, now, model) === null }
  recordModelFailure(id: string, model: string, reason: string, serverResetTime?: string): void { this.admin.recordModelFailure(id, model, reason, serverResetTime) }
  recordModelSuccess(id: string, model: string): void { this.admin.recordModelSuccess(id, model) }
  getActiveAccountId(family: ModelFamily = 'google', model?: string): string | undefined { return this.admin.getActiveAccountId(family, model) }
  recordSuccess(id: string, family: ModelFamily): void { this.admin.recordSuccess(id, family) }
  hasDedicatedGroup(id: string, family: ModelFamily): boolean { return this.getAccount(id)?.dedicatedGroups?.includes(family) === true }
  clearCooldown(id?: string, family?: ModelFamily, includeQuotaBench = false): void { this.admin.clearCooldown(id, family, includeQuotaBench) }
  getEarliestResetCountdown(family: ModelFamily): number | null { return earliestResetCountdown(this.data.accounts, family) }
  getEarliestAvailableCountdown(family: ModelFamily): number | null { return earliestAvailableCountdown(this.data.accounts, family) }

  deleteAccount(id: string): boolean {
    const wasActive = this.data.activeAccountIds?.google === id || this.data.lastActiveAccountId === id
    const ok = this.admin.deleteAccount(id)
    if (ok) {
      this.onAccountRemoved?.(id)
      const next = wasActive ? this.data.accounts.find((a) => a.enabled && !a.authRequired)?.id : undefined
      if (next) this.onAccountSwitch?.(next)
    }
    return ok
  }

  setAccountEnabled(id: string, enabled: boolean): boolean {
    if (enabled && macFileAuthOnly() && this.getAccount(id)?.systemHome) return false
    const wasActive = this.data.activeAccountIds?.google === id || this.data.lastActiveAccountId === id
    const ok = this.admin.setAccountEnabled(id, enabled)
    if (ok && (!enabled ? wasActive : !this.data.lastActiveAccountId)) {
      const next = this.data.accounts.find((a) => a.enabled && !a.authRequired)?.id
      if (next) this.onAccountSwitch?.(next)
    }
    return ok
  }

  setActiveAccount(id: string, family: ModelFamily = 'google'): boolean {
    const prev = this.getActiveAccountId(family), ok = this.admin.setActiveAccount(id, family)
    if (ok && id !== prev) this.onAccountSwitch?.(id, family)
    return ok
  }

  setPrimaryAccount(id: string): boolean {
    if (macFileAuthOnly() && this.getAccount(id)?.systemHome) return false
    const prev = this.data.primaryAccountId, ok = this.admin.setPrimaryAccount(id)
    if (ok && id !== prev) this.onAccountSwitch?.(id)
    return ok
  }

  reorderAccounts(ids: string[]): boolean {
    const prev = this.getActiveAccountId('google'), ok = this.admin.reorderAccounts(ids)
    if (ok) { const next = this.getActiveAccountId('google'); if (next && next !== prev) this.onAccountSwitch?.(next) }
    return ok
  }

  advanceAccount(fromId: string, family: ModelFamily, model?: string): string | null {
    const next = this.admin.advanceAccount(fromId, family, model)
    if (next && next !== fromId) this.onAccountSwitch?.(next, family)
    return next
  }

  updateAccountQuotas(id: string, quotas: Partial<Record<ModelFamily, FamilyQuotaInfo>>, email?: string): void {
    const acc = this.getAccount(id)
    if (!acc) return
    const prevQuotas = acc.quotas
    acc.quotas = { ...acc.quotas, ...quotas }
    if (email) acc.email = email
    const healed = resolveAccountPlanTier(acc)
    if (healed !== undefined && acc.planTier !== healed) { acc.planTier = healed; if (acc.planTierSource !== 'acp') delete acc.planTierSource }
    const now = Date.now()
    reconcileCooldownsFromQuota(acc, prevQuotas, quotas, now)
    for (const fam of freshlyExhaustedFamilies(acc, quotas, now)) {
      const pinned = this.data.activeAccountIds?.[fam]
      if (pinned === id || (pinned === undefined && this.data.lastActiveAccountId === id)) this.advanceAccount(id, fam)
      const ap = this.data.activeAccountIds?.argon
      if (fam === 'google' && argonSharesGoogleGroup(acc) && (ap === id || (ap === undefined && this.data.lastActiveAccountId === id))) this.advanceAccount(id, 'argon')
    }
    this.persist()
    this.onQuotaUpdated?.(acc)
  }

  noteQuotaUnavailable(id: string, state: QuotaUnavailableState): void { const a = this.getAccount(id); if (!a) return; a.quotaUnavailable = state; this.persist() }
  clearQuotaUnavailable(id: string): void { const a = this.getAccount(id); if (!a?.quotaUnavailable) return; delete a.quotaUnavailable; this.persist() }
  clearQuotaFamily(id: string, family: ModelFamily): void { const a = this.getAccount(id); if (!a?.quotas || a.quotas[family] === undefined) return; delete a.quotas[family]; this.persist() }
  noteDedicatedGroup(id: string, family: ModelFamily): void { const a = this.getAccount(id); if (!a || a.dedicatedGroups?.includes(family)) return; a.dedicatedGroups = [...(a.dedicatedGroups ?? []), family]; this.persist() }
  forgetDedicatedGroup(id: string, family: ModelFamily): void { const a = this.getAccount(id); if (!a?.dedicatedGroups?.includes(family)) return; a.dedicatedGroups = a.dedicatedGroups.filter((f) => f !== family); this.persist() }

  recordFailure(id: string, family: ModelFamily, reason: string, serverResetTime?: string): void {
    const prev = this.data.activeAccountIds?.[family] ?? this.data.lastActiveAccountId
    this.admin.recordFailure(id, family, reason, serverResetTime)
    const next = this.data.activeAccountIds?.[family] ?? this.data.lastActiveAccountId
    if (next && next !== prev) this.onAccountSwitch?.(next, family)
  }

  private syncSharedSelect(acc: ManagedAccount, family: ModelFamily): boolean {
    const peer = sharedArgonPeerFamily(acc, family)
    if (!peer) return false
    const curPeer = this.data.activeAccountIds?.[peer], curPeerAcc = curPeer ? this.getAccount(curPeer) : undefined
    if (peer === 'argon' && curPeerAcc && curPeerAcc.quotas?.argon !== undefined && !argonSharesGoogleGroup(curPeerAcc)) return false
    let changed = false
    if (curPeer !== acc.id && this.isAccountEligible(acc, peer)) { this.data.activeAccountIds![peer] = acc.id; changed = true }
    if (peer === 'google' && this.data.activeAccountIds?.google === acc.id && this.data.lastActiveAccountId !== acc.id) { this.data.lastActiveAccountId = acc.id; changed = true }
    return changed
  }

  selectAccount(family: ModelFamily, model?: string, quotaModel?: string): ManagedAccount | null {
    const now = Date.now()
    const candidates = this.data.accounts.filter((acc) => this.isAccountEligibleForModel(acc, family, model, now) && (!quotaModel || isModelQuotaClear(acc, family, quotaModel, now)))
    if (!candidates.length) return null
    const activeId = resolveFamilyPinnedId(this.data.accounts, this.data.activeAccountIds, family)
    const active = findPinnedCandidate(candidates, this.data.activeAccountIds, family)
    if (active) {
      if (!this.data.activeAccountIds) this.data.activeAccountIds = {}
      const famChanged = this.data.activeAccountIds[family] !== active.id
      if (famChanged) this.data.activeAccountIds[family] = active.id
      const peerMoved = this.syncSharedSelect(active, family)
      const needLast = (family === 'google' || !this.data.lastActiveAccountId) && this.data.lastActiveAccountId !== active.id
      if (famChanged || needLast || peerMoved) { if (needLast) this.data.lastActiveAccountId = active.id; this.persist() }
      return active
    }
    const picked = orderByExpiry(this.data.accounts, candidates, family, activeId, now)[0]!
    if (!this.data.activeAccountIds) this.data.activeAccountIds = {}
    this.data.activeAccountIds[family] = picked.id
    if (family === 'google' || !this.data.lastActiveAccountId) this.data.lastActiveAccountId = picked.id
    this.syncSharedSelect(picked, family)
    this.persist()
    if (activeId && activeId !== picked.id) this.onAccountSwitch?.(picked.id, family)
    return picked
  }

  findAccount(family: ModelFamily, model?: string, quotaModel?: string, avoid?: readonly string[]): ManagedAccount | null {
    const activeId = resolveFamilyPinnedId(this.data.accounts, this.data.activeAccountIds, family)
    return pickEligibleAccount(this.data.accounts, this, { family, ...(model === undefined ? {} : { model }), ...(quotaModel === undefined ? {} : { quotaModel }), ...(avoid === undefined ? {} : { avoid }), ...(activeId === undefined ? {} : { activeId }), now: Date.now() })
  }
}
