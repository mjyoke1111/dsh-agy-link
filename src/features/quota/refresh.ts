import { homedir } from 'node:os'
import { readTextCached } from '../../common/fast-io.ts'
import type { AccountPlanTier, AccountPlanTierSource, FamilyQuotaInfo, ManagedAccount, ModelFamily, QuotaUnavailableReason, QuotaUnavailableState } from '../../common/pool-types.ts'
import { accountHasArgon, isValidationRequiredAuthError, quotaSummarySuppressed } from '../../common/pool-types.ts'
import { QUOTA_FREE_TIER_RETRY_MS, QUOTA_LICENSE_RETRY_MS, QUOTA_SUMMARY_REFUSED_RETRY_MS } from '../../common/timeouts.ts'
import { shouldReleaseOrphanedCooldown, summaryHasArgonGroup } from '../../domain/quota/buckets.ts'
import { inferAccountPlanTier, type PlanTierGroupLike } from '../../domain/quota/tier.ts'
import { buildFamilyQuotas, buildModelsCatalog, type DiscoveredModelsResponse, type QuotaSummaryResponse, type UserQuotaResponse } from '../../domain/quota/parse.ts'
import type { QuotaSummaryFailure } from './http.ts'

interface PrimaryCredentialLike { raw: string; email?: string; savedAt: number }

export interface QuotaRefreshPool {
  readonly dir: string
  getAccounts(): readonly ManagedAccount[]
  markAuthRequired(id: string, reason?: string): void
  clearAuthRequired(id: string, force?: boolean): void
  noteDedicatedGroup(id: string, family: ModelFamily): void
  forgetDedicatedGroup(id: string, family: ModelFamily): void
  clearQuotaFamily(id: string, family: ModelFamily): void
  clearCooldown(id?: string, family?: ModelFamily, includeQuotaBench?: boolean): void
  hasDedicatedGroup(id: string, family: ModelFamily): boolean
  resetAccountIdentity(id: string, email: string): void
  updateAccountQuotas(id: string, quotas: Partial<Record<ModelFamily, FamilyQuotaInfo>>, email?: string): void
  noteQuotaUnavailable(id: string, state: QuotaUnavailableState): void
  clearQuotaUnavailable(id: string): void
  setAccountPlanTier?(id: string, tier: AccountPlanTier | undefined, source?: AccountPlanTierSource): boolean
}

export interface QuotaRefreshDeps {
  pool: QuotaRefreshPool
  shouldUseCli(): boolean
  readCliUsageFamilies(account: ManagedAccount): Promise<Partial<Record<ModelFamily, FamilyQuotaInfo>> | null>
  getValidAccessToken(account: ManagedAccount): Promise<string | null>
  proxyFor(account: ManagedAccount): string | undefined
  fetchUserInfo(token: string, proxyUrl?: string): Promise<{ email?: string; name?: string } | null>
  fetchQuotaSummary(token: string, proxyUrl?: string): Promise<QuotaSummaryResponse | null>
  fetchAvailableModels(token: string, proxyUrl?: string): Promise<DiscoveredModelsResponse | null>
  fetchUserQuota(token: string, proxyUrl?: string): Promise<UserQuotaResponse | null>
  getTokenFilePath(account: ManagedAccount): string
  detectEmailFromLogs(home: string): string | undefined
  readPrimaryCredential(baseDir: string): PrimaryCredentialLike | null
  writePrimaryCredential(cred: PrimaryCredentialLike, baseDir: string): boolean
  credentialFingerprint(raw: string | null | undefined): string | null
  summaryFailure?(): QuotaSummaryFailure | null
  lastCliUsageGroups?(): readonly PlanTierGroupLike[] | undefined
  readCliPlanTier?(account: ManagedAccount): Promise<AccountPlanTier | null>
  planTierReverifyDue?(account: ManagedAccount): boolean
}

function unavailableReason(failure: QuotaSummaryFailure | null, hasModelData: boolean): QuotaUnavailableReason {
  if (!failure) return hasModelData ? 'partial' : 'unreachable'
  if (failure.kind === 'network') return 'unreachable'
  if (failure.kind === 'http') return hasModelData ? 'partial' : 'unreachable'
  return failure.kind
}

function hasSiblingCollision(pool: QuotaRefreshPool, account: ManagedAccount, email: string, caseInsensitive: boolean): boolean {
  if (!account.dir || (caseInsensitive && account.systemHome)) return false
  const target = caseInsensitive ? email.toLowerCase() : email
  return pool.getAccounts().some((o) =>
    o.id !== account.id && o.email !== undefined && o.dir !== account.dir && (caseInsensitive ? o.email.toLowerCase() : o.email) === target)
}

async function applyCliQuotas(deps: QuotaRefreshDeps, account: ManagedAccount, cliFamilies: Partial<Record<ModelFamily, FamilyQuotaInfo>>, email: string | undefined, force: boolean): Promise<Partial<Record<ModelFamily, FamilyQuotaInfo>> | null> {
  if (email && email.toLowerCase() !== (account.email ?? '').toLowerCase()) {
    if (hasSiblingCollision(deps.pool, account, email, true)) {
      deps.pool.markAuthRequired(account.id, `stored credential belongs to ${email} (another account's login) — sign in again`)
      return null
    }
    if (account.email) deps.pool.resetAccountIdentity(account.id, email)
  }
  if (account.authRequired) deps.pool.clearAuthRequired(account.id)
  if (cliFamilies.argon) deps.pool.noteDedicatedGroup(account.id, 'argon')
  else {
    const groupSeenBefore = typeof deps.pool.hasDedicatedGroup === 'function' && deps.pool.hasDedicatedGroup(account.id, 'argon')
    deps.pool.clearQuotaFamily(account.id, 'argon')
    if (shouldReleaseOrphanedCooldown({ summaryAuthoritative: true, groupPresent: false, groupSeenBefore, hasCooldown: account.cooldowns?.argon !== undefined, familyImpossible: !accountHasArgon(account, deps.pool) })) {
      deps.pool.clearCooldown(account.id, 'argon')
    }
    deps.pool.forgetDedicatedGroup(account.id, 'argon')
  }
  if (!cliFamilies.openai && account.quotas?.openai !== undefined) deps.pool.clearQuotaFamily(account.id, 'openai')
  deps.pool.clearQuotaUnavailable(account.id)
  const cliTier = inferAccountPlanTier({ groups: deps.lastCliUsageGroups?.(), quotas: cliFamilies })
  const probeAcp = deps.readCliPlanTier !== undefined && account.planTierOverride === undefined &&
    (force || (account.planTierSource !== 'acp' && cliTier === 'pro') || (account.planTierSource === 'acp' && deps.planTierReverifyDue?.(account) === true))
  const acpTier = probeAcp ? await deps.readCliPlanTier!(account).catch(() => null) : null
  if (acpTier != null) deps.pool.setAccountPlanTier?.(account.id, acpTier, 'acp')
  else if (cliTier !== undefined) deps.pool.setAccountPlanTier?.(account.id, cliTier, 'inferred')
  deps.pool.updateAccountQuotas(account.id, cliFamilies, email)
  return cliFamilies
}

export async function refreshAccountQuotaPipeline(deps: QuotaRefreshDeps, account: ManagedAccount, force = false): Promise<Partial<Record<ModelFamily, FamilyQuotaInfo>> | null> {
  const now = Date.now()
  if (!force && account.quotas) {
    const latest = Math.max(...Object.values(account.quotas).map((q) => q?.updatedAt ?? 0))
    if (latest > 0 && now - latest < 10_000) return account.quotas
  }
  const home = account.systemHome || !account.dir ? homedir() : account.dir
  if (account.dir && process.platform === 'win32') {
    const stored = deps.readPrimaryCredential(deps.pool.dir)
    const own = readTextCached(deps.getTokenFilePath(account))
    const ownFp = own ? deps.credentialFingerprint(own) : null
    if (stored && ownFp !== null && ownFp === deps.credentialFingerprint(stored.raw)) {
      deps.pool.markAuthRequired(account.id, "stored credential is the primary account's — this login was overwritten, sign in again")
      return null
    }
  }

  let email = account.email
  if ((account.systemHome || !account.dir) && process.platform === 'win32') {
    const stored = deps.readPrimaryCredential(deps.pool.dir)
    if (stored?.email) email = stored.email
  }
  if (!email) {
    const detected = deps.detectEmailFromLogs(home)
    const siblings = new Set(deps.pool.getAccounts().filter((a) => a.id !== account.id && a.email).map((a) => a.email!))
    if (detected && !siblings.has(detected)) email = detected
  }

  if (deps.shouldUseCli()) {
    const cliFamilies = await deps.readCliUsageFamilies(account)
    if (cliFamilies && Object.keys(cliFamilies).length > 0) return applyCliQuotas(deps, account, cliFamilies, email, force)
  }

  const accessToken = await deps.getValidAccessToken(account)
  if (!accessToken) return null
  const proxy = deps.proxyFor(account)
  if (force) {
    const info = await deps.fetchUserInfo(accessToken, proxy)
    if (info?.email) {
      email = info.email
      if ((account.systemHome || !account.dir) && process.platform === 'win32') {
        const stored = deps.readPrimaryCredential(deps.pool.dir)
        if (stored && stored.email !== info.email) deps.writePrimaryCredential({ ...stored, email: info.email, savedAt: Date.now() }, deps.pool.dir)
      }
    }
  }
  if (email && email !== account.email) {
    if (hasSiblingCollision(deps.pool, account, email, false)) {
      deps.pool.markAuthRequired(account.id, `stored credential belongs to ${email} (another account's login) — sign in again`)
      return null
    }
    deps.pool.resetAccountIdentity(account.id, email)
  }

  const suppressSummary = !force && quotaSummarySuppressed(account, now)
  const [summary, discovered] = suppressSummary
    ? [null, await deps.fetchAvailableModels(accessToken, proxy)]
    : await Promise.all([deps.fetchQuotaSummary(accessToken, proxy), deps.fetchAvailableModels(accessToken, proxy)])
  const hasModelQuotas = Boolean(discovered?.models && Object.values(discovered.models).some((m) => m?.quotaInfo !== undefined))
  const userQuota = hasModelQuotas ? null : await deps.fetchUserQuota(accessToken, proxy).catch(() => null)
  if (!email) { const info = await deps.fetchUserInfo(accessToken, proxy); if (info?.email) email = info.email }

  const modelsCatalog = buildModelsCatalog(discovered, userQuota)
  let currentUnavailReason = account.quotaUnavailable?.reason
  let summaryAuthoritative = false
  if (!suppressSummary) {
    summaryAuthoritative = (summary?.groups?.length ?? 0) > 0 || (summary?.buckets?.length ?? 0) > 0
    if (summaryAuthoritative) {
      deps.pool.clearQuotaUnavailable(account.id)
      currentUnavailReason = undefined
    } else {
      const failure = deps.summaryFailure?.() ?? null
      const reason = unavailableReason(failure, Object.keys(modelsCatalog).length > 0)
      currentUnavailReason = reason
      const has5h = Object.values(account.quotas ?? {}).some((q) => typeof q?.remainingFraction === 'number' && (q.remainingFraction < 0.999 || (typeof q.resetTime === 'string' && q.resetTime.trim() !== '')))
      const retryMs = reason === 'no_summary_access' ? (has5h ? QUOTA_SUMMARY_REFUSED_RETRY_MS : QUOTA_FREE_TIER_RETRY_MS) : QUOTA_LICENSE_RETRY_MS
      deps.pool.noteQuotaUnavailable(account.id, {
        reason, since: account.quotaUnavailable?.reason === reason ? account.quotaUnavailable.since : now, retryAfter: now + retryMs,
        ...(failure?.detail !== undefined ? { detail: failure.detail } : {}), ...(failure?.actionUrl !== undefined ? { actionUrl: failure.actionUrl } : {}),
      })
      if ((reason === 'validation_required' || reason === 'tos_violation') && !account.authRequired) {
        deps.pool.markAuthRequired(account.id, `${reason === 'tos_violation' ? 'TOS_VIOLATION' : 'VALIDATION_REQUIRED'}${failure?.actionUrl ? ` (${failure.actionUrl})` : ''}`)
      }
    }
  }
  if (!summary && Object.keys(modelsCatalog).length === 0) return null
  if (account.authRequired && currentUnavailReason !== 'validation_required' && currentUnavailReason !== 'tos_violation') {
    deps.pool.clearAuthRequired(account.id, summaryAuthoritative && isValidationRequiredAuthError(account.authError))
  }

  const { familyQuotas, summaryGroups } = buildFamilyQuotas({ summary, modelsCatalog, prevQuotas: account.quotas, now })
  if (summaryGroups.length > 0) {
    if (summaryHasArgonGroup(summaryGroups)) deps.pool.noteDedicatedGroup(account.id, 'argon')
    else {
      const groupSeenBefore = deps.pool.hasDedicatedGroup(account.id, 'argon')
      if (familyQuotas.argon === undefined) deps.pool.clearQuotaFamily(account.id, 'argon')
      if (shouldReleaseOrphanedCooldown({ summaryAuthoritative: true, groupPresent: false, groupSeenBefore, hasCooldown: account.cooldowns?.argon !== undefined, familyImpossible: !accountHasArgon(account, deps.pool, { source: 'discovered', models: Object.keys(modelsCatalog).map((id) => ({ id })) }) })) {
        deps.pool.clearCooldown(account.id, 'argon')
      }
      deps.pool.forgetDedicatedGroup(account.id, 'argon')
    }
    if (familyQuotas.openai === undefined && account.quotas?.openai !== undefined) deps.pool.clearQuotaFamily(account.id, 'openai')
  }
  const restTier = inferAccountPlanTier({
    groups: summaryGroups, quotas: familyQuotas, modelIds: Object.keys(modelsCatalog),
    quotaUnavailable: currentUnavailReason === 'no_summary_access'
      ? { reason: 'no_summary_access', since: now, retryAfter: now + (Object.values(account.quotas ?? {}).some((q) => typeof q?.remainingFraction === 'number') ? QUOTA_SUMMARY_REFUSED_RETRY_MS : QUOTA_FREE_TIER_RETRY_MS) }
      : account.quotaUnavailable,
  })
  if (restTier !== undefined) deps.pool.setAccountPlanTier?.(account.id, restTier, 'inferred')
  deps.pool.updateAccountQuotas(account.id, familyQuotas, email)
  return familyQuotas
}
