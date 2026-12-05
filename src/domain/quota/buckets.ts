import type { FamilyQuotaInfo, ModelFamily } from '../../common/pool-types.ts'
export { computeQuotaPacing, FIVE_HOUR_WINDOW_MS, WEEKLY_WINDOW_MS, type QuotaPaceStatus, type QuotaPacing } from '../../common/quota-pacing.ts'

export const mergeFallbackFamilyQuota = (prev: FamilyQuotaInfo | undefined, fallback: FamilyQuotaInfo): FamilyQuotaInfo =>
  prev && typeof prev.remainingFraction === 'number' ? prev : fallback

export interface QuotaGroupShape { displayName?: string; description?: string; buckets?: readonly { bucketId?: string; displayName?: string }[] }

export function summaryHasArgonGroup(groups: readonly QuotaGroupShape[]): boolean {
  return groups.some((group) => {
    const fields: (string | undefined)[] = [group.displayName]
    for (const b of group.buckets ?? []) fields.push(b.bucketId, b.displayName)
    return fields.some((v) => typeof v === 'string' && v.toLowerCase().includes('argon'))
  })
}

export const shouldReleaseOrphanedCooldown = (state: { summaryAuthoritative: boolean; groupPresent: boolean; groupSeenBefore: boolean; hasCooldown: boolean; familyImpossible?: boolean }): boolean =>
  state.summaryAuthoritative && !state.groupPresent && state.hasCooldown && (state.groupSeenBefore || state.familyImpossible === true)

export const pickFamilyQuota = (prev: FamilyQuotaInfo | undefined, fresh: FamilyQuotaInfo, summaryAuthoritative: boolean): FamilyQuotaInfo =>
  summaryAuthoritative ? fresh : mergeFallbackFamilyQuota(prev, fresh)

export const QUOTA_WINDOW_MATCH_TOLERANCE_MS = 5 * 60_000
export const WEEKLY_WINDOW_MIN_RESET_MS = 6 * 3600_000

export function looksLikeWeeklyWindow(resetTime?: string, now = Date.now()): boolean {
  if (typeof resetTime !== 'string' || !resetTime.trim()) return false
  const at = Date.parse(resetTime)
  return Number.isFinite(at) && at - now > WEEKLY_WINDOW_MIN_RESET_MS
}

export function undoWeeklyInFiveHourSlot(row: FamilyQuotaInfo | undefined, now = Date.now()): FamilyQuotaInfo | undefined {
  if (!row || typeof row.remainingFraction !== 'number' || !looksLikeWeeklyWindow(row.resetTime, now)) return row
  if (typeof row.weeklyFraction === 'number' && !sameQuotaWindow(row.resetTime, row.weeklyResetTime)) return row
  return { ...row, remainingFraction: undefined, resetTime: undefined, weeklyFraction: row.weeklyFraction ?? row.remainingFraction, weeklyResetTime: row.weeklyFraction === undefined ? row.resetTime : row.weeklyResetTime }
}

export function isStale5hBucket(remainingFraction?: number, resetTime?: string, now = Date.now()): boolean {
  if (remainingFraction !== 1 || !resetTime) return false
  const ms = Date.parse(resetTime) - now
  return ms > 4.5 * 3600_000 && ms < 5.2 * 3600_000
}

export function sameQuotaWindow(a?: string, b?: string, toleranceMs = QUOTA_WINDOW_MATCH_TOLERANCE_MS): boolean {
  if (!a || !b) return false
  const ta = Date.parse(a), tb = Date.parse(b)
  return Number.isFinite(ta) && Number.isFinite(tb) && Math.abs(ta - tb) <= toleranceMs
}

const GROUP_MODEL_LIST_RE = /models\s+within\s+this\s+group\s*:\s*(.+)/i

export function thirdPartyFamiliesForGroup(name: string | undefined, description: string | undefined): Array<'anthropic' | 'openai'> {
  const n = (name ?? '').toLowerCase(), d = (description ?? '').toLowerCase()
  const memberMatch = GROUP_MODEL_LIST_RE.exec(d)
  if (memberMatch?.[1]) {
    const m = memberMatch[1], out: Array<'anthropic' | 'openai'> = []
    if (m.includes('claude')) out.push('anthropic')
    if (m.includes('gpt') || m.includes('openai')) out.push('openai')
    if (out.length) return out
  }
  const hasClaude = n.includes('claude') || d.includes('claude'), hasGpt = n.includes('gpt') || d.includes('gpt') || n.includes('openai') || d.includes('openai')
  return hasClaude && hasGpt ? ['anthropic', 'openai'] : hasClaude ? ['anthropic'] : hasGpt ? ['openai'] : []
}

export function quotaDescriptionOmitsFamily(family: ModelFamily, description: string | undefined): boolean {
  if ((family !== 'openai' && family !== 'anthropic') || typeof description !== 'string' || !description.trim()) return false
  const m = GROUP_MODEL_LIST_RE.exec(description)?.[1]?.toLowerCase()
  if (!m) return false
  return family === 'openai' ? !m.includes('gpt') && !m.includes('openai') : !m.includes('claude')
}
