import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import { statSafe } from '../../common/fast-io.ts'
import {
  argonSharesGoogleGroup, effectiveFamilyCooldown, isTerminalAuthError, isValidationRequiredAuthError,
  sharedArgonPeerFamily, type AccountPlanTier, type AccountPlanTierSource, type AccountPoolData,
  type ManagedAccount, type ModelFamily,
} from '../../common/pool-types.ts'
import { resolvePlanTierMutation } from '../../common/plan-tier.ts'
import { normalizeModelFamily } from '../../common/quota-bench.ts'
import { applyModelFailure, clearModelCooldown, cooldownUntilFor, dropLegacyModelScopedFamilyCooldowns } from './model-cooldown.ts'
import { isAccountEligible, orderByExpiry, type DedicatedGroupSource } from './selection.ts'
import { AccountAuthFlags } from './auth-state.ts'
import { materializePrimaryAccount, settleRemovedAccount } from './primary-slot.ts'

export interface PoolAdminDeps {
  baseDir: string
  authStrikes: Map<string, number>
  getData(): AccountPoolData
  persist(): void
  markKnown(id: string): void
  ensureIsolatedKeychain(dir: string): void
  pool: DedicatedGroupSource
  selectAccount(family: ModelFamily, model?: string): ManagedAccount | null
}

function clearActivePointers(data: AccountPoolData, id: string): void {
  if (data.lastActiveAccountId === id) data.lastActiveAccountId = undefined
  if (data.activeAccountIds) {
    for (const [fam, accId] of Object.entries(data.activeAccountIds)) {
      if (accId === id) delete data.activeAccountIds[fam as ModelFamily]
    }
  }
}

export class PoolAdmin {
  private readonly authFlags: AccountAuthFlags
  constructor(private readonly deps: PoolAdminDeps) { this.authFlags = new AccountAuthFlags(this.deps) }

  private account(id: string): ManagedAccount | undefined { return this.deps.getData().accounts.find((a) => a.id === id) }

  private canSyncSharedPeer(data: AccountPoolData, acc: ManagedAccount | undefined, fam: ModelFamily): ModelFamily | undefined {
    const peer = sharedArgonPeerFamily(acc, fam)
    if (!peer) return undefined
    const cur = peer === 'argon' && data.activeAccountIds?.argon ? this.account(data.activeAccountIds.argon) : undefined
    return cur && cur.quotas?.argon !== undefined && !argonSharesGoogleGroup(cur) ? undefined : peer
  }

  createStagingSlot(): { id: string; dir: string } {
    const id = `acc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
    const dir = join(this.deps.baseDir, `staging_${id}`)
    mkdirSync(join(dir, '.gemini', 'antigravity-cli'), { recursive: true })
    return { id, dir }
  }

  commitStagingAccount(id: string, dir: string, alias?: string, email?: string, proxyUrl?: string): ManagedAccount {
    const data = this.deps.getData()
    const finalDir = join(this.deps.baseDir, id)
    try { if (statSafe(dir)) renameSync(dir, finalDir) } catch {}
    const trimmed = alias?.trim()
    const newAccount: ManagedAccount = {
      id, alias: trimmed || `Backup Google account ${data.accounts.length + 1}`, defaultAlias: !trimmed,
      dir: statSafe(finalDir) ? finalDir : dir, ...(email ? { email } : {}), ...(proxyUrl ? { proxyUrl } : {}),
      enabled: true, createdAt: Date.now(), cooldowns: {}, quotas: {},
    }
    if (process.platform === 'darwin' && newAccount.dir) this.deps.ensureIsolatedKeychain(newAccount.dir)
    data.accounts.push(newAccount)
    this.deps.markKnown(newAccount.id)
    this.deps.persist()
    return newAccount
  }

  cleanupStagingSlot(dir: string): void {
    try { if (statSafe(dir)) rmSync(dir, { recursive: true, force: true }) } catch {}
  }

  sweepStaleStaging(minAgeMs = 30 * 60_000): number {
    let removed = 0
    const cutoff = Date.now() - Math.max(0, minAgeMs)
    try {
      for (const entry of readdirSync(this.deps.baseDir)) {
        if (!entry.startsWith('staging_')) continue
        const full = join(this.deps.baseDir, entry)
        if (minAgeMs > 0) { const st = statSafe(full); if (!st || st.mtimeMs > cutoff) continue }
        rmSync(full, { recursive: true, force: true })
        removed++
      }
    } catch {}
    return removed
  }

  createAccountSlot(alias?: string): ManagedAccount {
    const data = this.deps.getData()
    const id = `acc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
    const dir = join(this.deps.baseDir, id)
    mkdirSync(join(dir, '.gemini', 'antigravity-cli'), { recursive: true })
    if (process.platform === 'darwin') this.deps.ensureIsolatedKeychain(dir)
    const trimmed = alias?.trim()
    const newAccount: ManagedAccount = {
      id, alias: trimmed || `Backup Google account ${data.accounts.length + 1}`, defaultAlias: !trimmed,
      dir, enabled: true, createdAt: Date.now(), cooldowns: {}, quotas: {},
    }
    data.accounts.push(newAccount)
    this.deps.markKnown(newAccount.id)
    this.deps.persist()
    return newAccount
  }

  deleteAccount(id: string): boolean {
    const data = this.deps.getData()
    const idx = data.accounts.findIndex((a) => a.id === id)
    if (idx === -1) return false
    const [removed] = data.accounts.splice(idx, 1)
    if (removed?.dir && !removed.systemHome) {
      const rel = relative(this.deps.baseDir, removed.dir)
      if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && statSafe(removed.dir)) {
        try { rmSync(removed.dir, { recursive: true, force: true }) } catch {}
      }
    }
    settleRemovedAccount(data, removed, this.deps.baseDir)
    clearActivePointers(data, id)
    this.deps.persist()
    return true
  }

  ensurePrimaryAccount(proxyUrl?: string, alias?: string): ManagedAccount {
    return materializePrimaryAccount(this.deps.getData(), this.deps, { proxyUrl, alias })
  }

  setAccountProxy(id: string, proxyUrl?: string): boolean {
    const acc = this.account(id)
    if (!acc) return false
    acc.proxyUrl = proxyUrl?.trim() ? proxyUrl.trim() : undefined
    this.deps.persist()
    return true
  }

  setAccountAlias(id: string, alias: string): boolean {
    const acc = this.account(id)
    if (!acc) return false
    acc.alias = alias.trim()
    acc.defaultAlias = false
    this.deps.persist()
    return true
  }

  setAccountPlanTier(id: string, tier: AccountPlanTier | undefined, source: AccountPlanTierSource = 'inferred'): boolean {
    const acc = this.account(id)
    if (!acc) return false
    const next = resolvePlanTierMutation(acc, tier, source)
    if (!next.changed) return true
    if (next.planTier === undefined) delete acc.planTier; else acc.planTier = next.planTier
    if (next.planTierSource === undefined) delete acc.planTierSource; else acc.planTierSource = next.planTierSource
    this.deps.persist()
    return true
  }

  setPlanTierOverride(id: string, tier: AccountPlanTier | undefined): boolean {
    const acc = this.account(id)
    if (!acc) return false
    const next = tier === 'unknown' ? undefined : tier
    if (acc.planTierOverride === next) return true
    if (next === undefined) delete acc.planTierOverride; else acc.planTierOverride = next
    this.deps.persist()
    return true
  }

  setAccountEnabled(id: string, enabled: boolean): boolean {
    const data = this.deps.getData()
    const acc = this.account(id)
    if (!acc) return false
    acc.enabled = enabled
    if (!enabled) clearActivePointers(data, id)
    this.deps.persist()
    return true
  }

  markAccountActive(id: string, family: ModelFamily = 'google'): void {
    const data = this.deps.getData()
    data.activeAccountIds ??= {}
    const peer = this.canSyncSharedPeer(data, this.account(id), family)
    const updatesGoogle = family === 'google' || peer === 'google'
    if (data.activeAccountIds[family] === id && (!peer || data.activeAccountIds[peer] === id) && (!updatesGoogle || data.lastActiveAccountId === id)) return
    data.activeAccountIds[family] = id
    if (peer) data.activeAccountIds[peer] = id
    if (updatesGoogle || !data.lastActiveAccountId) data.lastActiveAccountId = id
    this.deps.persist()
  }

  setActiveAccount(id: string, family: ModelFamily = 'google'): boolean {
    const data = this.deps.getData()
    const acc = this.account(id)
    const now = Date.now()
    if (!acc || !isAccountEligible(acc, family, now, this.deps.pool)) return false
    data.activeAccountIds ??= {}
    data.activeAccountIds[family] = id
    data.manualPinAtByFamily ??= {}
    data.manualPinAtByFamily[family] = now
    const peer = this.canSyncSharedPeer(data, acc, family)
    if (peer && isAccountEligible(acc, peer, now, this.deps.pool)) {
      data.activeAccountIds[peer] = id
      data.manualPinAtByFamily[peer] = now
    }
    if (family === 'google' || peer === 'google' || !data.lastActiveAccountId) data.lastActiveAccountId = id
    this.deps.persist()
    return true
  }

  markAuthRequired(id: string, reason?: string): void { this.authFlags.mark(id, reason) }
  noteAuthFailure(id: string, reason?: string): boolean { return this.authFlags.noteFailure(id, reason) }
  clearAuthRequired(id: string, force = false): void { this.authFlags.clear(id, force) }
  noteAuthReverifyAttempt(id: string): void { this.authFlags.noteReverifyAttempt(id) }
  healAuthFlagsFromQuota(): string[] { return this.authFlags.healFromQuota() }

  resetAccountIdentity(id: string, newEmail: string, resetAlias = false): void {
    const acc = this.account(id)
    if (!acc) return
    acc.email = newEmail; acc.cooldowns = {}; acc.quotas = {}
    delete acc.modelCooldowns; delete acc.quotaGateClearedAt; delete acc.dedicatedGroups
    delete acc.planTier; delete acc.planTierSource; delete acc.planTierOverride; delete acc.quotaUnavailable
    delete acc.authRequired; delete acc.authError; delete acc.authMarkedAt; delete acc.authReverifyAttempts
    this.deps.authStrikes.delete(id)
    if (resetAlias && acc.systemHome) { acc.alias = 'Primary account (system sign-in)'; acc.defaultAlias = true }
    this.deps.persist()
  }

  clearAccountEmail(id: string): void {
    const acc = this.account(id)
    if (!acc) return
    delete acc.email
    this.deps.persist()
  }

  setPrimaryAccount(id: string): boolean {
    const data = this.deps.getData()
    const idx = data.accounts.findIndex((a) => a.id === id)
    if (idx === -1) return false
    const [acc] = data.accounts.splice(idx, 1)
    if (!acc) return false
    acc.enabled = true; data.primaryAccountId = id; data.accounts.unshift(acc)
    if (!acc.authRequired) { data.activeAccountIds = { google: id, anthropic: id, openai: id }; data.lastActiveAccountId = id }
    data.manualPinAt = Date.now(); data.manualPinAtByFamily = {}
    this.deps.persist()
    return true
  }

  reorderAccounts(ids: string[]): boolean {
    const data = this.deps.getData()
    const map = new Map(data.accounts.map((a) => [a.id, a]))
    const reordered: ManagedAccount[] = []
    for (const id of ids) { const acc = map.get(id); if (acc) { reordered.push(acc); map.delete(id) } }
    for (const remaining of map.values()) reordered.push(remaining)
    data.accounts = reordered; data.activeAccountIds = {}; data.lastActiveAccountId = undefined
    data.manualPinAt = Date.now(); data.manualPinAtByFamily = {}
    this.deps.persist()
    return true
  }

  setMode(_mode: 'sequential' = 'sequential'): void { this.deps.getData().mode = 'sequential'; this.deps.persist() }

  dropModelScopedCooldowns(): number {
    const dropped = dropLegacyModelScopedFamilyCooldowns(this.deps.getData().accounts)
    if (dropped > 0) this.deps.persist()
    return dropped
  }

  clearCooldown(id?: string, family?: ModelFamily, includeQuotaBench = false): void {
    const now = Date.now()
    const targetFamily = family ? (normalizeModelFamily(family) ?? family) : undefined
    const clearOne = (acc: ManagedAccount): void => {
      acc.cooldowns ??= {}
      const sharedArgon = argonSharesGoogleGroup(acc)
      if (targetFamily) {
        delete acc.cooldowns[targetFamily]
        if (targetFamily === 'google' && (sharedArgon || !acc.quotas?.argon)) delete acc.cooldowns.argon
        if (targetFamily === 'argon' && includeQuotaBench && sharedArgon) delete acc.cooldowns.google
      } else acc.cooldowns = {}
      acc.modelCooldowns = {}
      if (!includeQuotaBench) return
      const families: ModelFamily[] = targetFamily
        ? ((targetFamily === 'google' && (sharedArgon || !acc.quotas?.argon)) || (targetFamily === 'argon' && sharedArgon) ? ['google', 'argon'] : [targetFamily])
        : [...new Set([...(Object.keys(acc.quotas ?? {}) as ModelFamily[]), ...(sharedArgon ? (['argon'] as ModelFamily[]) : [])])]
      if (families.length === 0) return
      acc.quotaGateClearedAt ??= {}
      for (const fam of families) {
        const updatedAt = acc.quotas?.[fam]?.updatedAt ?? (fam === 'argon' ? acc.quotas?.google?.updatedAt : undefined)
        acc.quotaGateClearedAt[fam] = Math.max(now, updatedAt ?? 0)
      }
    }
    if (id) { const acc = this.account(id); if (!acc) return; clearOne(acc) }
    else for (const acc of this.deps.getData().accounts) clearOne(acc)
    this.deps.persist()
  }

  recordModelFailure(id: string, model: string, reason: string, serverResetTime?: string): void {
    const acc = this.account(id)
    if (!acc) return
    applyModelFailure(acc, model, reason, serverResetTime, this.deps.getData())
    this.deps.persist()
  }

  recordModelSuccess(id: string, model: string): void {
    const acc = this.account(id)
    if (acc && clearModelCooldown(acc, model)) this.deps.persist()
  }

  recordFailure(id: string, family: ModelFamily, reason: string, serverResetTime?: string): void {
    const data = this.deps.getData()
    const acc = this.account(id)
    if (!acc) return
    acc.cooldowns ??= {}
    const now = Date.now()
    const failures = (effectiveFamilyCooldown(acc, family)?.consecutiveFailures ?? 0) + 1
    const entry = { cooldownUntil: cooldownUntilFor(data, failures, reason, serverResetTime, now), reason, consecutiveFailures: failures, recordedAt: now }
    acc.cooldowns[family] = entry
    const peer = sharedArgonPeerFamily(acc, family)
    if (peer) acc.cooldowns[peer] = { ...entry }
    const owns = (fam: ModelFamily): boolean => {
      const p = data.activeAccountIds?.[fam]
      if (p !== undefined) return p === id
      return (fam === 'google' || (fam === 'argon' && argonSharesGoogleGroup(acc))) && (data.lastActiveAccountId === id || data.lastActiveAccountId === undefined)
    }
    if (owns(family)) this.advanceAccount(id, family)
    if (peer && owns(peer)) this.advanceAccount(id, peer)
    this.deps.persist()
  }

  recordSuccess(id: string, family: ModelFamily): void {
    const acc = this.account(id)
    if (!acc) return
    acc.lastUsedAt = Date.now()
    const unavail = acc.quotaUnavailable?.reason
    const stickyAuth = isTerminalAuthError(acc.authError) || isValidationRequiredAuthError(acc.authError) || unavail === 'tos_violation' || unavail === 'validation_required'
    if (acc.authRequired && !stickyAuth) { delete acc.authRequired; delete acc.authError; delete acc.authMarkedAt; delete acc.authReverifyAttempts }
    if (acc.cooldowns?.[family]) delete acc.cooldowns[family]
    const peer = sharedArgonPeerFamily(acc, family)
    if (peer && acc.cooldowns?.[peer]) delete acc.cooldowns[peer]
    this.deps.authStrikes.delete(id)
    this.deps.persist()
  }

  advanceAccount(fromId: string, family: ModelFamily, model?: string): string | null {
    const data = this.deps.getData()
    const now = Date.now()
    const candidates = data.accounts.filter((a) => a.id !== fromId && isAccountEligible(a, family, now, this.deps.pool, model))
    if (candidates.length === 0) return null
    const next = orderByExpiry(data.accounts, candidates, family, fromId, now, this.deps.authStrikes)[0]!
    data.activeAccountIds ??= {}
    data.activeAccountIds[family] = next.id
    const peer = this.canSyncSharedPeer(data, next, family)
    const peerCur = peer ? data.activeAccountIds[peer] : undefined
    const peerAcc = peerCur ? this.account(peerCur) : undefined
    if (peer && (peerCur === fromId || peerCur === undefined || !peerAcc || argonSharesGoogleGroup(peerAcc) || peer === 'argon') && isAccountEligible(next, peer, now, this.deps.pool)) {
      data.activeAccountIds[peer] = next.id
    }
    if (family === 'google' || (peer === 'google' && data.activeAccountIds.google === next.id) || !data.lastActiveAccountId) data.lastActiveAccountId = next.id
    this.deps.persist()
    return next.id
  }

  getActiveAccountId(family: ModelFamily = 'google', model?: string): string | undefined {
    const data = this.deps.getData()
    const now = Date.now()
    const pinnedId = data.activeAccountIds?.[family]
    if (pinnedId) {
      const pinned = data.accounts.find((a) => a.id === pinnedId)
      if (pinned && isAccountEligible(pinned, family, now, this.deps.pool, model)) return pinned.id
    }
    if (pinnedId === undefined && data.lastActiveAccountId && (family === 'google' || family === 'argon')) {
      const active = data.accounts.find((a) => a.id === data.lastActiveAccountId)
      if (active && (family === 'google' || argonSharesGoogleGroup(active)) && isAccountEligible(active, family, now, this.deps.pool, model)) return active.id
    }
    const next = this.deps.selectAccount(family, model)
    if (next) return next.id
    const latest = this.deps.getData()
    return latest.accounts.find((a) => a.id === latest.primaryAccountId && a.enabled)?.id ?? latest.accounts.find((a) => a.enabled)?.id
  }
}
