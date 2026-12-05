import { accountHasArgon, argonSharesGoogleGroup, effectiveFamilyCooldown, effectiveFamilyQuota, isTerminalAuthError, modelMatches, sharedArgonPeerFamily, type FamilyQuotaInfo, type ManagedAccount, type ModelFamily } from './pool-types.ts'
import { isAuthoritativeAuthError, looksLikeValidationRequired } from './types.ts'

export const LOW_QUOTA_5H = 0.10
export const LOW_QUOTA_WEEKLY = 0.05
export type QuotaFamily = 'google' | 'argon' | 'anthropic' | 'openai'
export const QUOTA_FAMILIES: readonly QuotaFamily[] = ['google', 'argon', 'anthropic', 'openai']

export function normalizeModelFamily(raw?: string): ModelFamily | undefined {
  if (!raw) return undefined
  const c = raw.trim().toLowerCase()
  if (c === 'google' || c === 'gemini') return 'google'
  if (c === 'argon') return 'argon'
  if (c === 'anthropic' || c === 'claude') return 'anthropic'
  if (c === 'openai' || c === 'gpt' || c === 'gpt-oss') return 'openai'
  return c === 'unknown' ? 'unknown' : undefined
}

function isWindowBenched(fraction: number | undefined, resetTime: string | undefined, threshold: number, now: number): boolean {
  if (typeof fraction !== 'number' || fraction > threshold) return false
  if (!resetTime) return true
  const resetMs = Date.parse(resetTime)
  return Number.isNaN(resetMs) || resetMs > now
}

export const is5hQuotaBenched = (quota: FamilyQuotaInfo | undefined, clearedAt: number | undefined, now: number): boolean =>
  Boolean(quota && !(clearedAt !== undefined && (quota.updatedAt ?? 0) <= clearedAt) && isWindowBenched(quota.remainingFraction, quota.resetTime, LOW_QUOTA_5H, now))

export const isWeeklyQuotaBenched = (quota: FamilyQuotaInfo | undefined, clearedAt: number | undefined, now: number): boolean =>
  Boolean(quota && !(clearedAt !== undefined && (quota.updatedAt ?? 0) <= clearedAt) && isWindowBenched(quota.weeklyFraction, quota.weeklyResetTime, LOW_QUOTA_WEEKLY, now))

export function effectiveQuotaGateClearedAt(acc: ManagedAccount, family: ModelFamily): number | undefined {
  const direct = acc.quotaGateClearedAt?.[family]
  const peerFam = sharedArgonPeerFamily(acc, family)
  const peer = peerFam ? acc.quotaGateClearedAt?.[peerFam] : undefined
  if (direct === undefined) return peer
  if (peer === undefined) return direct
  return Math.max(direct, peer)
}

export function isQuotaBenched(acc: ManagedAccount, family: ModelFamily, now: number, model?: string): boolean {
  const quota = effectiveFamilyQuota(acc, family)
  if (!quota) return false
  const clearedAt = effectiveQuotaGateClearedAt(acc, family)
  if (is5hQuotaBenched(quota, clearedAt, now) || isWeeklyQuotaBenched(quota, clearedAt, now)) return true
  if (!model?.trim() || !Array.isArray(quota.models) || (clearedAt !== undefined && (quota.updatedAt ?? 0) <= clearedAt)) return false
  const matched = quota.models.filter((m) => modelMatches(model, m.modelId))
  return matched.length > 0 && matched.every((m) => isWindowBenched(m.remainingFraction, m.resetTime ?? quota.resetTime, LOW_QUOTA_WEEKLY, now))
}

export const accountHasActiveCooldown = (acc: ManagedAccount, now: number): boolean => Object.values(acc.cooldowns ?? {}).some((cd) => Boolean(cd && cd.cooldownUntil > now))
export const accountHasQuotaBench = (acc: ManagedAccount, now: number): boolean => QUOTA_FAMILIES.some((fam) => isQuotaBenched(acc, fam, now))
export const isFamilyInCooldown = (acc: ManagedAccount, family: ModelFamily, now: number): boolean => { const cd = effectiveFamilyCooldown(acc, family); return Boolean(cd && cd.cooldownUntil > now) }
export const isFamilyCooling = (acc: ManagedAccount, family: ModelFamily, now: number): boolean => isFamilyInCooldown(acc, family, now) || isQuotaBenched(acc, family, now)

export const accountKnownFamilies = (acc: ManagedAccount): QuotaFamily[] =>
  QUOTA_FAMILIES.filter((fam) => fam === 'argon' ? !argonSharesGoogleGroup(acc) && accountHasArgon(acc) : acc.quotas?.[fam] !== undefined || acc.cooldowns?.[fam] !== undefined)

export const accountCoolingFamilies = (acc: ManagedAccount, now: number): QuotaFamily[] => accountKnownFamilies(acc).filter((fam) => isFamilyCooling(acc, fam, now))
export function isAccountFullyCooling(acc: ManagedAccount, now: number): boolean {
  const known = accountKnownFamilies(acc)
  return known.length === 0 ? accountHasActiveCooldown(acc, now) : known.every((fam) => isFamilyCooling(acc, fam, now))
}

export type AccountAuthState = 'healthy' | 'relogin' | 'review' | 'validation' | 'tos'
export function accountAuthState(acc: ManagedAccount): AccountAuthState {
  const reason = acc.quotaUnavailable?.reason
  if (reason === 'tos_violation') return 'tos'
  if (reason === 'validation_required') return 'validation'
  if (acc.authRequired !== true) return 'healthy'
  if (isTerminalAuthError(acc.authError)) return 'tos'
  if (looksLikeValidationRequired(acc.authError)) return 'validation'
  return isAuthoritativeAuthError(acc.authError ?? '') ? 'relogin' : 'review'
}
export const isAccountCriticalAuth = (acc: ManagedAccount): boolean => accountAuthState(acc) !== 'healthy'
