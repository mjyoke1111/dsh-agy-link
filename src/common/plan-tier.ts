import type { AccountPlanTier, AccountPlanTierSource, FamilyQuotaInfo, ManagedAccount, ModelFamily, QuotaUnavailableState } from './pool-types.ts'

export interface PlanTierGroupLike {
  name?: string; displayName?: string; description?: string
  buckets?: readonly { id?: string; bucketId?: string; name?: string; displayName?: string; window?: string }[]
}

const groupName = (g: PlanTierGroupLike): string => (g.name ?? g.displayName ?? '').toLowerCase()
const groupDesc = (g: PlanTierGroupLike): string => (g.description ?? '').toLowerCase()
const isDedicatedArgonGroup = (g: PlanTierGroupLike): boolean =>
  groupName(g).includes('argon') || (g.buckets ?? []).some((b) => (b.id ?? b.bucketId ?? '').toLowerCase().includes('argon') || (b.name ?? b.displayName ?? '').toLowerCase().includes('argon'))
const isGeminiGroup = (g: PlanTierGroupLike): boolean => !isDedicatedArgonGroup(g) && (groupName(g).includes('gemini') || groupDesc(g).includes('gemini'))

function isUnmetered5hPlaceholder(q: FamilyQuotaInfo | undefined, now: number): boolean {
  if (typeof q?.remainingFraction !== 'number' || q.remainingFraction < 0.999 || typeof q.resetTime !== 'string' || !q.resetTime) return false
  const ms = Date.parse(q.resetTime) - now
  return ms > 4.5 * 3_600_000 && ms < 5.2 * 3_600_000
}

const hasFiveHourBucket = (g: PlanTierGroupLike): boolean => (g.buckets ?? []).some((b) => { const w = (b.window ?? b.id ?? b.bucketId ?? '').toLowerCase(); return w.includes('5h') || w.includes('five_hour') || w.includes('5-hour') || w.includes('five') })
const hasWeeklyBucket = (g: PlanTierGroupLike): boolean => (g.buckets ?? []).some((b) => (b.window ?? b.id ?? b.bucketId ?? '').toLowerCase().includes('week'))

export interface PlanTierEvidence { argonDedicated: boolean; has5h: boolean; hasWeekly: boolean }

export function collectPlanTierEvidence(input: { groups?: readonly PlanTierGroupLike[]; quotas?: Partial<Record<ModelFamily, FamilyQuotaInfo>>; dedicatedGroups?: readonly ModelFamily[]; modelIds?: readonly string[]; now?: number }): PlanTierEvidence {
  const groups = input.groups ?? [], now = input.now ?? Date.now(), quotas = input.quotas ?? {}
  const argonDedicated = groups.some(isDedicatedArgonGroup) || quotas.argon !== undefined || input.dedicatedGroups?.includes('argon') === true
  const geminiGroup = groups.find(isGeminiGroup)
  const has5h = geminiGroup
    ? hasFiveHourBucket(geminiGroup)
    : (typeof quotas.google?.remainingFraction === 'number' && !isUnmetered5hPlaceholder(quotas.google, now)) || groups.some(hasFiveHourBucket) || Object.values(quotas).some((q) => typeof q?.remainingFraction === 'number' && !isUnmetered5hPlaceholder(q, now))
  const hasWeekly = geminiGroup
    ? hasWeeklyBucket(geminiGroup)
    : typeof quotas.google?.weeklyFraction === 'number' || groups.some(hasWeeklyBucket) || Object.values(quotas).some((q) => typeof q?.weeklyFraction === 'number')
  return { argonDedicated, has5h, hasWeekly }
}

export function inferAccountPlanTier(input: { groups?: readonly PlanTierGroupLike[]; quotas?: Partial<Record<ModelFamily, FamilyQuotaInfo>>; dedicatedGroups?: readonly ModelFamily[]; quotaUnavailable?: QuotaUnavailableState; modelIds?: readonly string[]; now?: number }): AccountPlanTier | undefined {
  for (const g of input.groups ?? []) if (/\b(?:enterprise|business|workspace)\b/i.test(`${groupName(g)} ${groupDesc(g)}`)) return 'enterprise'
  const ev = collectPlanTierEvidence(input)
  if (input.quotaUnavailable?.reason === 'no_summary_access' && !ev.has5h) return 'free'
  if (ev.argonDedicated || ev.has5h) return 'pro'
  return ev.hasWeekly ? 'free' : undefined
}

function extractTierRecord(payload: unknown): { id: string; name: string } | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const obj = payload as Record<string, unknown>
  let candidate: unknown = obj
  if ('_meta' in obj || 'meta' in obj) {
    const meta = obj._meta ?? obj.meta
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null
    const agy = (meta as Record<string, unknown>).antigravity
    if (!agy || typeof agy !== 'object' || Array.isArray(agy)) return null
    candidate = (agy as Record<string, unknown>).tier
  }
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null
  const rec = candidate as Record<string, unknown>
  const id = typeof rec.id === 'string' ? rec.id.trim().toLowerCase() : ''
  const name = typeof rec.name === 'string' ? rec.name.trim().toLowerCase() : ''
  return id === '' && name === '' ? null : { id, name }
}

export function parseAcpPlanTier(payload: unknown): AccountPlanTier | undefined {
  const rec = extractTierRecord(payload)
  if (!rec) return undefined
  const { id, name } = rec
  if (/(?:^|[-_])(?:enterprise|business|workspace|paygo)(?:$|[-_])|^gcp[-_]/.test(id) || /\b(?:enterprise|business|workspace)\b/.test(name)) return 'enterprise'
  if (/(?:^|[-_])ultra(?:$|[-_])/.test(id) || /\bultra\b/.test(name)) return 'ultra'
  if (/(?:^|[-_])(?:pro|plus|standard)(?:$|[-_])/.test(id) || /\b(?:pro|plus|standard)\b/.test(name)) return 'pro'
  if (/(?:^|[-_])(?:free|legacy)(?:$|[-_])/.test(id) || /\b(?:free|legacy)\b/.test(name)) return 'free'
  return undefined
}

export function isStalePlanTier(tier: AccountPlanTier, ev: PlanTierEvidence, quotaUnavailable?: QuotaUnavailableState, source?: AccountPlanTierSource): boolean {
  if (tier === 'free') return ev.has5h
  if (tier === 'ultra') return source === 'acp' ? quotaUnavailable?.reason === 'no_summary_access' && !ev.has5h : true
  return tier === 'pro' ? quotaUnavailable?.reason === 'no_summary_access' && !ev.has5h : false
}

export function resolvePlanTierMutation(
  current: { planTier?: AccountPlanTier; planTierSource?: AccountPlanTierSource },
  nextTier: AccountPlanTier | undefined,
  source: AccountPlanTierSource = 'inferred',
): { changed: boolean; planTier: AccountPlanTier | undefined; planTierSource: AccountPlanTierSource | undefined } {
  const normalized = nextTier === 'unknown' ? undefined : nextTier
  if (source === 'acp') {
    const planTierSource: AccountPlanTierSource | undefined = normalized === undefined ? undefined : 'acp'
    return { changed: current.planTier !== normalized || current.planTierSource !== planTierSource, planTier: normalized, planTierSource }
  }
  if (current.planTierSource === 'acp' && (normalized === current.planTier || ((current.planTier === 'ultra' || current.planTier === 'enterprise') && normalized === 'pro'))) {
    return { changed: false, planTier: current.planTier, planTierSource: current.planTierSource }
  }
  return { changed: current.planTier !== normalized || current.planTierSource !== undefined, planTier: normalized, planTierSource: undefined }
}

export function resolveAccountPlanTier(acc: ManagedAccount, discoveredModelIds?: readonly string[]): AccountPlanTier | undefined {
  if (acc.planTierOverride !== undefined && acc.planTierOverride !== 'unknown') return acc.planTierOverride
  const evidence = collectPlanTierEvidence({ quotas: acc.quotas, dedicatedGroups: acc.dedicatedGroups, modelIds: discoveredModelIds })
  const inferred = inferAccountPlanTier({ quotas: acc.quotas, dedicatedGroups: acc.dedicatedGroups, quotaUnavailable: acc.quotaUnavailable, modelIds: discoveredModelIds })
  const persisted = acc.planTier && acc.planTier !== 'unknown' ? acc.planTier : undefined
  if (persisted === undefined) return inferred
  return isStalePlanTier(persisted, evidence, acc.quotaUnavailable, acc.planTierSource) ? (inferred ?? persisted) : persisted
}
