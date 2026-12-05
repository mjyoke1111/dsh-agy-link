import { baseModelSlug, sharedArgonPeerFamily, type FamilyCooldownState, type FamilyQuotaInfo, type ManagedAccount, type ModelFamily } from '../../common/pool-types.ts'
import { LOW_QUOTA_5H, LOW_QUOTA_WEEKLY } from '../../common/quota-bench.ts'
import { FIVE_HOUR_WINDOW_MS, WEEKLY_WINDOW_MS } from '../../common/quota-pacing.ts'
import { QUOTA_WINDOW_MATCH_TOLERANCE_MS } from '../quota/buckets.ts'

export const FULL_QUOTA_THRESHOLD = 0.999
export const COOLDOWN_FRESH_GRACE_MS = 2 * 60_000

const parseIsoMs = (iso?: string): number | null => {
  if (typeof iso !== 'string' || !iso.trim()) return null
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : null
}

function windowRolledOver(prevResetStr: string | undefined, newResetStr: string | undefined, windowMs: number, newFraction: number | undefined, lowThreshold: number, cdRecordedAt: number | undefined): boolean {
  if (typeof newFraction === 'number' && newFraction <= lowThreshold) return false
  const newResetMs = parseIsoMs(newResetStr)
  if (newResetMs === null) return false
  const prevResetMs = parseIsoMs(prevResetStr)
  if (prevResetMs !== null && newResetMs - prevResetMs > QUOTA_WINDOW_MATCH_TOLERANCE_MS) return true
  return cdRecordedAt !== undefined && cdRecordedAt < newResetMs - windowMs - QUOTA_WINDOW_MATCH_TOLERANCE_MS
}

function isCooldownSuperseded(cd: FamilyCooldownState, prevQuota: FamilyQuotaInfo | undefined, newQuota: FamilyQuotaInfo, summaryTrusted: boolean, now: number): boolean {
  if (cd.cooldownUntil <= now) return false
  if (newQuota.updatedAt !== undefined && prevQuota?.updatedAt !== undefined && newQuota.updatedAt <= prevQuota.updatedAt) return false
  const has5h = typeof newQuota.remainingFraction === 'number', hasWeekly = typeof newQuota.weeklyFraction === 'number'
  if ((!has5h && !hasWeekly) || (has5h && newQuota.remainingFraction! <= LOW_QUOTA_5H) || (hasWeekly && newQuota.weeklyFraction! <= LOW_QUOTA_WEEKLY)) return false
  if (windowRolledOver(prevQuota?.resetTime, newQuota.resetTime, FIVE_HOUR_WINDOW_MS, newQuota.remainingFraction, LOW_QUOTA_5H, cd.recordedAt)
    || windowRolledOver(prevQuota?.weeklyResetTime, newQuota.weeklyResetTime, WEEKLY_WINDOW_MS, newQuota.weeklyFraction, LOW_QUOTA_WEEKLY, cd.recordedAt)
    || (typeof prevQuota?.remainingFraction === 'number' && prevQuota.remainingFraction <= LOW_QUOTA_5H && has5h && newQuota.remainingFraction! > LOW_QUOTA_5H)
    || (typeof prevQuota?.weeklyFraction === 'number' && prevQuota.weeklyFraction <= LOW_QUOTA_WEEKLY && hasWeekly && newQuota.weeklyFraction! > LOW_QUOTA_WEEKLY)) return true
  if (!summaryTrusted || (has5h && newQuota.remainingFraction! < FULL_QUOTA_THRESHOLD) || (hasWeekly && newQuota.weeklyFraction! < FULL_QUOTA_THRESHOLD)) return false
  return !(cd.recordedAt !== undefined && now - cd.recordedAt < COOLDOWN_FRESH_GRACE_MS)
}

function reconcileModelCooldowns(acc: ManagedAccount, prevQuota: FamilyQuotaInfo | undefined, newQuota: FamilyQuotaInfo, summaryTrusted: boolean, now: number): boolean {
  if (!acc.modelCooldowns || !Array.isArray(newQuota.models) || !newQuota.models.length) return false
  let changed = false
  for (const [slug, mcd] of Object.entries(acc.modelCooldowns)) {
    if (!mcd || mcd.cooldownUntil <= now) continue
    const matched = newQuota.models.filter((m) => baseModelSlug(m.modelId) === slug)
    const numericFractions = matched.map((m) => m.remainingFraction).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    if (!numericFractions.length) continue
    const prevMatched = prevQuota?.models?.find((m) => baseModelSlug(m.modelId) === slug)
    const repReset = matched.find((m) => typeof m.resetTime === 'string' && m.resetTime !== '')?.resetTime
    const syntheticNew: FamilyQuotaInfo = { remainingFraction: Math.min(...numericFractions), ...(repReset !== undefined ? { resetTime: repReset } : {}), ...(newQuota.updatedAt !== undefined ? { updatedAt: newQuota.updatedAt } : {}) }
    const syntheticPrev: FamilyQuotaInfo | undefined = prevMatched
      ? { ...(prevMatched.remainingFraction !== undefined ? { remainingFraction: prevMatched.remainingFraction } : {}), ...(prevMatched.resetTime !== undefined ? { resetTime: prevMatched.resetTime } : {}), ...(prevQuota?.updatedAt !== undefined ? { updatedAt: prevQuota.updatedAt } : {}) }
      : undefined
    if (isCooldownSuperseded(mcd, syntheticPrev, syntheticNew, summaryTrusted, now)) { delete acc.modelCooldowns[slug]; changed = true }
  }
  return changed
}

export function reconcileCooldownsFromQuota(acc: ManagedAccount, prevQuotas: Partial<Record<ModelFamily, FamilyQuotaInfo>>, incomingQuotas: Partial<Record<ModelFamily, FamilyQuotaInfo>>, now = Date.now()): boolean {
  const unavail = acc.quotaUnavailable?.reason
  const summaryTrusted = unavail === undefined || unavail === 'no_summary_access'
  let changed = false
  for (const [famKey, info] of Object.entries(incomingQuotas) as [ModelFamily, FamilyQuotaInfo | undefined][]) {
    if (!info) continue
    const prev = prevQuotas[famKey], peer = sharedArgonPeerFamily(acc, famKey)
    const directCd = acc.cooldowns?.[famKey], peerCd = peer ? acc.cooldowns?.[peer] : undefined
    if (directCd && isCooldownSuperseded(directCd, prev, info, summaryTrusted, now)) {
      delete acc.cooldowns[famKey]; changed = true
      if (peer && acc.cooldowns?.[peer]) delete acc.cooldowns[peer]
    } else if (peer && peerCd && isCooldownSuperseded(peerCd, prev, info, summaryTrusted, now)) {
      delete acc.cooldowns[peer]; changed = true
    }
    if (reconcileModelCooldowns(acc, prev, info, summaryTrusted, now)) changed = true
  }
  return changed
}
