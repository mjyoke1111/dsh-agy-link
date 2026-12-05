import { isArgonModel, modelFamilyOf, type FamilyQuotaInfo, type ModelFamily, type ModelQuotaInfo } from '../../common/pool-types.ts'
import { isStale5hBucket, looksLikeWeeklyWindow, pickFamilyQuota, sameQuotaWindow, thirdPartyFamiliesForGroup, undoWeeklyInFiveHourSlot } from './buckets.ts'

export interface DiscoveredModelEntry { quotaInfo?: { remainingFraction?: number; resetTime?: string }; displayName?: string; modelName?: string }
export interface DiscoveredModelsResponse { models?: Record<string, DiscoveredModelEntry>; agentModelSorts?: Array<{ groups?: Array<{ modelIds?: string[] }> }> }
export interface QuotaSummaryBucket { bucketId?: string; displayName?: string; window?: string; resetTime?: string; description?: string; remainingFraction?: number; remainingAmount?: number }
export interface QuotaSummaryGroup { displayName?: string; description?: string; buckets?: QuotaSummaryBucket[] }
export interface QuotaSummaryResponse { groups?: QuotaSummaryGroup[]; buckets?: QuotaSummaryBucket[]; description?: string }
export interface UserQuotaBucket { modelId?: string; tokenType?: string; remainingFraction?: number; remainingAmount?: number; resetTime?: string }
export interface UserQuotaResponse { buckets?: UserQuotaBucket[] }
export interface FamilyQuotaAggregate { familyQuotas: Partial<Record<ModelFamily, FamilyQuotaInfo>>; summaryGroups: QuotaSummaryGroup[] }

function parseBucketFraction(rawRemaining: unknown, resetTime?: string, remainingAmount?: unknown): number | undefined {
  if (typeof rawRemaining === 'number' && Number.isFinite(rawRemaining)) return Math.min(1, Math.max(0, rawRemaining))
  if (rawRemaining === undefined && ((typeof resetTime === 'string' && resetTime.trim() !== '') || remainingAmount === 0)) return 0
  return undefined
}

export function buildModelsCatalog(discovered: DiscoveredModelsResponse | null, userQuota: UserQuotaResponse | null): Record<string, DiscoveredModelEntry> {
  const catalog: Record<string, DiscoveredModelEntry> = { ...(discovered?.models || {}) }
  if (userQuota && Array.isArray(userQuota.buckets)) {
    for (const b of userQuota.buckets) {
      if (!b.modelId) continue
      const frac = parseBucketFraction(b.remainingFraction, b.resetTime, b.remainingAmount)
      if (frac !== undefined) {
        const existing = catalog[b.modelId]
        catalog[b.modelId] = { ...existing, quotaInfo: { remainingFraction: frac, resetTime: b.resetTime || existing?.quotaInfo?.resetTime } }
      }
    }
  }
  return catalog
}

function collectSummaryGroups(summary: QuotaSummaryResponse | null): QuotaSummaryGroup[] {
  const out: QuotaSummaryGroup[] = []
  if (summary) {
    if (Array.isArray(summary.groups)) out.push(...summary.groups)
    if (Array.isArray(summary.buckets) && summary.buckets.length > 0) out.push({ displayName: summary.description || 'Quota', buckets: summary.buckets })
  }
  return out
}

function ingestSummaryGroups(summaryGroups: readonly QuotaSummaryGroup[], now: number, familyQuotas: Partial<Record<ModelFamily, FamilyQuotaInfo>>, stale5hFamilies: Set<ModelFamily>): void {
  for (const group of summaryGroups) {
    const dName = (group.displayName || '').toLowerCase(), desc = (group.description || '').toLowerCase()
    const hasArgonBucket = Array.isArray(group.buckets) && group.buckets.some((b) => (b.bucketId || '').toLowerCase().includes('argon') || (b.displayName || '').toLowerCase().includes('argon'))
    const isArgon = dName.includes('argon') || hasArgonBucket
    const isGoogle = !isArgon && (dName.includes('gemini') || desc.includes('gemini'))
    const targetFamilies: ModelFamily[] = isArgon ? ['argon'] : isGoogle ? ['google'] : thirdPartyFamiliesForGroup(group.displayName, group.description)
    let fiveHourFrac: number | undefined, fiveHourReset: string | undefined, weeklyFrac: number | undefined, weeklyReset: string | undefined
    for (const b of group.buckets || []) {
      const w = (b.window || b.bucketId || '').toLowerCase()
      const frac = parseBucketFraction(b.remainingFraction, b.resetTime, b.remainingAmount)
      if (w.includes('5h') || w.includes('five_hour') || w.includes('5-hour')) { fiveHourFrac = frac; fiveHourReset = b.resetTime }
      else if (w.includes('weekly') || w.includes('week')) { weeklyFrac = frac; weeklyReset = b.resetTime }
    }
    for (const fam of targetFamilies) {
      if (isStale5hBucket(fiveHourFrac, fiveHourReset, now)) stale5hFamilies.add(fam)
      familyQuotas[fam] = { remainingFraction: fiveHourFrac, resetTime: fiveHourReset, weeklyFraction: weeklyFrac, weeklyResetTime: weeklyReset, description: group.description, updatedAt: now }
    }
  }
}

function fallbackFamilyRow(params: { fam: ModelFamily; prevFamily: FamilyQuotaInfo | undefined; remaining: number; resetTime: string | undefined; now: number; summaryAuthoritative: boolean }): FamilyQuotaInfo {
  const { fam, prevFamily, remaining, resetTime, now, summaryAuthoritative } = params
  if (fam === 'argon') return { ...(prevFamily ?? {}), remainingFraction: undefined, resetTime: undefined, weeklyFraction: remaining, weeklyResetTime: resetTime, updatedAt: now }
  if (looksLikeWeeklyWindow(resetTime, now)) {
    const keptWeekly = typeof prevFamily?.weeklyFraction === 'number' && prevFamily.weeklyFraction <= remaining
    return { ...(prevFamily ?? {}), weeklyFraction: keptWeekly ? prevFamily?.weeklyFraction : remaining, weeklyResetTime: keptWeekly ? prevFamily?.weeklyResetTime ?? resetTime : resetTime, updatedAt: now }
  }
  return pickFamilyQuota(prevFamily, { remainingFraction: remaining, resetTime, updatedAt: now }, summaryAuthoritative)
}

function ingestModelCatalog(params: { modelsCatalog: Record<string, DiscoveredModelEntry>; prevQuotas: Partial<Record<ModelFamily, FamilyQuotaInfo>>; now: number; summaryAuthoritative: boolean; familyQuotas: Partial<Record<ModelFamily, FamilyQuotaInfo>>; stale5hFamilies: Set<ModelFamily> }): Partial<Record<ModelFamily, ModelQuotaInfo[]>> {
  const { modelsCatalog, prevQuotas, now, summaryAuthoritative, familyQuotas, stale5hFamilies } = params
  const familyModels: Partial<Record<ModelFamily, ModelQuotaInfo[]>> = {}
  for (const [modelId, entry] of Object.entries(modelsCatalog)) {
    const quotaFamily = modelFamilyOf(modelId)
    if (quotaFamily === 'unknown') continue
    const resetTime = entry.quotaInfo?.resetTime
    const foldedArgon5h = quotaFamily === 'argon' && summaryAuthoritative && !familyQuotas.argon && isArgonModel(familyQuotas.google?.description) && !looksLikeWeeklyWindow(resetTime, now)
    const fam: ModelFamily = foldedArgon5h ? 'google' : quotaFamily
    const remaining = parseBucketFraction(entry.quotaInfo?.remainingFraction, resetTime)
    if (remaining === undefined) continue
    ;(familyModels[fam] ??= []).push({ modelId, displayName: entry.displayName || modelId, remainingFraction: remaining, resetTime })
    const prevFamily = undoWeeklyInFiveHourSlot(prevQuotas[fam], now)
    if (!familyQuotas[fam]) {
      familyQuotas[fam] = fallbackFamilyRow({ fam, prevFamily, remaining, resetTime, now, summaryAuthoritative })
      continue
    }
    const fq = familyQuotas[fam]!
    const modelIsWeekly = (fam === 'argon' && fq.resetTime === undefined)
      || (fq.resetTime === undefined && looksLikeWeeklyWindow(resetTime, now))
      || (sameQuotaWindow(resetTime, fq.weeklyResetTime) && !sameQuotaWindow(resetTime, fq.resetTime))
    if (modelIsWeekly) {
      if (remaining < (fq.weeklyFraction ?? 1)) { fq.weeklyFraction = remaining; fq.weeklyResetTime = resetTime }
      continue
    }
    if (remaining < (fq.remainingFraction ?? 1) || stale5hFamilies.has(fam)) {
      fq.remainingFraction = remaining; fq.resetTime = resetTime; stale5hFamilies.delete(fam)
    }
    if (fam === 'argon' && fq.weeklyFraction === undefined) { fq.weeklyFraction = remaining; fq.weeklyResetTime = resetTime }
  }
  return familyModels
}

export function buildFamilyQuotas(params: { summary: QuotaSummaryResponse | null; modelsCatalog: Record<string, DiscoveredModelEntry>; prevQuotas: Partial<Record<ModelFamily, FamilyQuotaInfo>>; now: number }): FamilyQuotaAggregate {
  const { summary, modelsCatalog, prevQuotas, now } = params
  const familyQuotas: Partial<Record<ModelFamily, FamilyQuotaInfo>> = {}, stale5hFamilies = new Set<ModelFamily>()
  const summaryGroups = collectSummaryGroups(summary)
  if (summaryGroups.length > 0) ingestSummaryGroups(summaryGroups, now, familyQuotas, stale5hFamilies)
  if (Object.keys(modelsCatalog).length > 0) {
    const familyModels = ingestModelCatalog({ modelsCatalog, prevQuotas, now, summaryAuthoritative: summaryGroups.length > 0, familyQuotas, stale5hFamilies })
    for (const [famKey, list] of Object.entries(familyModels)) if (familyQuotas[famKey as ModelFamily]) familyQuotas[famKey as ModelFamily]!.models = list
  }
  return { familyQuotas, summaryGroups }
}
