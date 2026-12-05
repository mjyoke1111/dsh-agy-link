import { EFFORT_SUFFIX_RE } from './reasoning.ts'

export type ModelFamily = 'google' | 'argon' | 'anthropic' | 'openai' | 'unknown'
export type AccountPlanTier = 'ultra' | 'pro' | 'free' | 'enterprise' | 'unknown'
export type AccountPlanTierSource = 'inferred' | 'acp'

export function isArgonModel(modelId?: string): boolean {
  if (!modelId) return false
  const lower = modelId.trim().toLowerCase()
  return lower.includes('argon') || lower === 'gemini-pro-orchestrator-g1-pro'
}

export function modelFamilyOf(modelId?: string): ModelFamily {
  if (!modelId) return 'unknown'
  const id = modelId.toLowerCase()
  if (isArgonModel(id)) return 'argon'
  if (id.startsWith('claude-') || id.includes('claude')) return 'anthropic'
  if (id.startsWith('gemini-') || id.startsWith('gemma-') || id.includes('gemini')) return 'google'
  if (id.startsWith('gpt-') || id.startsWith('openai/') || id.includes('gpt-oss')) return 'openai'
  return 'unknown'
}

export const argonSharesGoogleGroup = (acc?: ManagedAccount | null): boolean => Boolean(acc && isArgonModel(acc.quotas?.google?.description))

export function sharedArgonPeerFamily(acc?: ManagedAccount | null, family?: ModelFamily): ModelFamily | undefined {
  if (!argonSharesGoogleGroup(acc)) return undefined
  return family === 'argon' ? 'google' : family === 'google' ? 'argon' : undefined
}

export function effectiveFamilyCooldown(acc: ManagedAccount | null | undefined, family: ModelFamily): FamilyCooldownState | undefined {
  const direct = acc?.cooldowns?.[family]
  const peerFam = sharedArgonPeerFamily(acc, family)
  const peer = peerFam ? acc?.cooldowns?.[peerFam] : undefined
  if (!direct) return peer
  if (!peer) return direct
  return peer.cooldownUntil > direct.cooldownUntil ? peer : direct
}

export function effectiveFamilyQuota(acc: ManagedAccount | null | undefined, family: ModelFamily): FamilyQuotaInfo | undefined {
  if (!acc) return undefined
  return family === 'argon' && argonSharesGoogleGroup(acc) ? (acc.quotas?.google ?? acc.quotas?.argon) : acc.quotas?.[family]
}

export function resolveFamilyPinnedId(accounts: readonly ManagedAccount[], activeAccountIds: Partial<Record<ModelFamily, string>> | undefined, family: ModelFamily): string | undefined {
  const direct = activeAccountIds?.[family]
  if (direct) return direct
  const peerFam = family === 'argon' ? 'google' : family === 'google' ? 'argon' : undefined
  const peerId = peerFam ? activeAccountIds?.[peerFam] : undefined
  if (!peerId) return undefined
  const peer = accounts.find((a) => a.id === peerId)
  return peer && argonSharesGoogleGroup(peer) ? peer.id : undefined
}

export interface ModelQuotaInfo { modelId: string; displayName?: string; remainingFraction?: number; resetTime?: string }
export interface FamilyQuotaInfo {
  remainingFraction?: number; resetTime?: string; weeklyFraction?: number; weeklyResetTime?: string
  description?: string; updatedAt?: number; models?: ModelQuotaInfo[]
}
export interface FamilyCooldownState { cooldownUntil: number; reason: string; consecutiveFailures: number; recordedAt?: number }
export interface ManagedAccount {
  id: string; alias: string; defaultAlias?: boolean; email?: string; dir: string; systemHome?: boolean
  proxyUrl?: string; enabled: boolean; createdAt: number; lastUsedAt?: number
  authRequired?: boolean; authError?: string; authMarkedAt?: number; authReverifyAttempts?: number
  cooldowns: Partial<Record<ModelFamily, FamilyCooldownState>>
  modelCooldowns?: Record<string, FamilyCooldownState>
  quotas: Partial<Record<ModelFamily, FamilyQuotaInfo>>
  quotaGateClearedAt?: Partial<Record<ModelFamily, number>>
  dedicatedGroups?: ModelFamily[]
  planTier?: AccountPlanTier; planTierSource?: AccountPlanTierSource; planTierOverride?: AccountPlanTier
  quotaUnavailable?: QuotaUnavailableState
}
export type QuotaUnavailableReason = 'no_license' | 'no_summary_access' | 'validation_required' | 'tos_violation' | 'auth' | 'unreachable' | 'partial'
export interface QuotaUnavailableState { reason: QuotaUnavailableReason; since: number; retryAfter: number; detail?: string; actionUrl?: string }

export function quotaSummarySuppressed(account: ManagedAccount, now = Date.now()): boolean {
  const s = account.quotaUnavailable
  return Boolean(s && (s.reason === 'no_license' || s.reason === 'no_summary_access' || s.reason === 'validation_required' || s.reason === 'tos_violation') && s.retryAfter > now)
}

export function accountPollSuppressed(account: ManagedAccount, now = Date.now()): boolean {
  const s = account.quotaUnavailable
  return Boolean(s && (s.reason === 'no_license' || s.reason === 'validation_required' || s.reason === 'tos_violation') && s.retryAfter > now)
}

export function accountHasArgon(
  acc?: ManagedAccount | null,
  pool?: { hasDedicatedGroup?: (id: string, family: ModelFamily) => boolean } | null,
  catalog?: { source?: string; models?: readonly { id: string }[] } | null,
): boolean {
  if (!acc) return false
  if (acc.quotas?.argon !== undefined) return true
  if (pool && typeof pool.hasDedicatedGroup === 'function' && pool.hasDedicatedGroup(acc.id, 'argon')) return true
  if (acc.quotas?.google?.models?.some((m) => isArgonModel(m.modelId)) || isArgonModel(acc.quotas?.google?.description)) return true
  if (Array.isArray(acc.quotas?.google?.models)) return false
  return catalog?.source === 'discovered' ? (catalog.models?.some((m) => isArgonModel(m.id)) ?? false) : false
}

export function baseModelSlug(id: string): string {
  const s = id.trim().toLowerCase().replace(/\./g, '-')
  if (s === 'claude-opus-4-6' || s === 'claude-opus-4-8' || s === 'claude-opus-4-5') return 'claude-opus-4-6'
  if (s === 'claude-sonnet-4-5') return 'claude-sonnet-4-6'
  return s.replace(EFFORT_SUFFIX_RE, '')
}

export function modelMatches(requestedModel: string, candidateModelId: string): boolean {
  if (!requestedModel || !candidateModelId) return false
  const r = requestedModel.trim().toLowerCase(), c = candidateModelId.trim().toLowerCase()
  return r === c || baseModelSlug(r) === baseModelSlug(c)
}

function quotaSupportsModel(
  acc: ManagedAccount, clean: string,
  pool?: { hasDedicatedGroup?: (id: string, family: ModelFamily) => boolean } | null,
  catalog?: { source?: string; models?: readonly { id: string }[] } | null,
): boolean {
  const fm = acc.quotas?.[modelFamilyOf(clean)]?.models
  if (Array.isArray(fm) && fm.some((m) => modelMatches(clean, m.modelId))) return true
  const lower = clean.toLowerCase()
  if (lower === 'gemini-pro-orchestrator-neon') return Array.isArray(fm) && fm.some((m) => modelMatches('gemini-4-neon', m.modelId))
  if (lower === 'gemini-pro-orchestrator' || lower === 'gemini-pro-orchestrator-carbon') return Array.isArray(fm) && fm.some((m) => modelMatches('gemini-4-carbon', m.modelId))
  if (lower === 'gemini-pro-orchestrator-g1-pro' || lower === 'gemini-pro-orchestrator-argon') return accountHasArgon(acc, pool, catalog)
  return false
}

export function accountSupportsModel(
  acc?: ManagedAccount | null, model?: string,
  pool?: { hasDedicatedGroup?: (id: string, family: ModelFamily) => boolean } | null,
  catalog?: { source?: string; models?: readonly { id: string }[] } | null,
): boolean {
  if (!acc) return false
  if (!model || model.trim() === '') return true
  const clean = model.trim()
  if (isArgonModel(clean)) return accountHasArgon(acc, pool, catalog)
  if (catalog?.source === 'discovered' && Array.isArray(catalog.models) && catalog.models.length > 0) {
    return catalog.models.some((m) => modelMatches(clean, m.id)) || quotaSupportsModel(acc, clean, pool, catalog)
  }
  const familyQuota = acc.quotas?.[modelFamilyOf(clean)]
  if (familyQuota) return Array.isArray(familyQuota.models) && familyQuota.models.length > 0 ? quotaSupportsModel(acc, clean, pool, catalog) : true
  if (acc.quotas && Object.keys(acc.quotas).length > 0 && acc.quotas.google !== undefined) return false
  return true
}

export type AccountHealthStatus = 'healthy' | 'cooldown' | 'auth_required' | 'disabled'
export interface AccountHealthInfo { status: AccountHealthStatus; message?: string; cooldownMs?: number }

export function shouldPollAccount(account: ManagedAccount): boolean {
  if (!account.enabled || account.authRequired) return false
  const now = Date.now()
  if (accountPollSuppressed(account, now)) return false
  const quotaFamilies = Object.entries(account.quotas ?? {}).filter(([, q]) => q !== undefined).map(([fam]) => fam as ModelFamily)
  if (quotaFamilies.length > 0) {
    return !quotaFamilies.every((fam) => { const cd = effectiveFamilyCooldown(account, fam); return Boolean(cd && cd.cooldownUntil > now) })
  }
  for (const cd of Object.values(account.cooldowns ?? {})) if (cd && cd.cooldownUntil > now) return false
  return true
}

export {
  AUTH_CONFIRM_STRIKES, AUTH_FAST_REVERIFY_MS, AUTH_REVERIFY_DELAY_MS, AUTH_REVERIFY_MAX_MS,
  authReverifyDelayMs, isTerminalAuthError, isValidationRequiredAuthError, needsAuthReverify,
} from './pool-health.ts'

export function getAccountHealth(account: ManagedAccount, family: ModelFamily = 'google'): AccountHealthInfo {
  if (!account.enabled) return { status: 'disabled', message: 'Account disabled' }
  const unavail = account.quotaUnavailable?.reason
  if (account.authRequired || unavail === 'tos_violation' || unavail === 'validation_required') {
    return { status: 'auth_required', message: account.authError || (unavail === 'tos_violation' ? 'TOS_VIOLATION' : unavail === 'validation_required' ? 'VALIDATION_REQUIRED' : 'Authentication required') }
  }
  const cd = effectiveFamilyCooldown(account, family)
  if (cd && cd.cooldownUntil > Date.now()) return { status: 'cooldown', message: cd.reason, cooldownMs: cd.cooldownUntil - Date.now() }
  return { status: 'healthy' }
}

export interface AccountPoolData {
  version: 1; mode: 'sequential'; defaultCooldownMs: number; maxCooldownMs: number
  primaryAccountId?: string; primaryDismissed?: boolean; primarySeeded?: boolean
  activeAccountIds?: Partial<Record<ModelFamily, string>>; lastActiveAccountId?: string
  manualPinAt?: number; manualPinAtByFamily?: Partial<Record<ModelFamily, number>>
  resolvedActiveAccountIds?: Partial<Record<ModelFamily, string>>; activeAccountId?: string
  systemProxy?: string; accounts: ManagedAccount[]
}

export const defaultPoolData = (): AccountPoolData => ({ version: 1, mode: 'sequential', defaultCooldownMs: 15 * 60 * 1000, maxCooldownMs: 60 * 60 * 1000, accounts: [] })
