import { accountHasArgon, argonSharesGoogleGroup, baseModelSlug, effectiveFamilyCooldown, effectiveFamilyQuota, resolveFamilyPinnedId, type FamilyQuotaInfo, type ManagedAccount, type ModelFamily } from '../../common/pool-types.ts'
import { isAccountCriticalAuth, isQuotaBenched, LOW_QUOTA_5H, LOW_QUOTA_WEEKLY } from '../../common/quota-bench.ts'
import { computeQuotaPacing, FIVE_HOUR_WINDOW_MS, WEEKLY_WINDOW_MS } from '../../common/quota-pacing.ts'

export { isQuotaBenched, LOW_QUOTA_5H, LOW_QUOTA_WEEKLY, resolveFamilyPinnedId }
export type AccountIneligibilityReason = 'disabled' | 'auth' | 'cooldown' | 'quota' | 'unsupported' | 'model-unsupported' | 'model-cooldown'
export interface DedicatedGroupSource {
  hasDedicatedGroup?: (id: string, family: ModelFamily) => boolean
  isModelSupported?: (acc: ManagedAccount, model: string) => boolean
  catalogForAccount?: (id: string) => { source?: string; models?: readonly { id: string }[] } | undefined
}

export function explainIneligibility(acc: ManagedAccount, family: ModelFamily, now: number, pool?: DedicatedGroupSource | null, model?: string): AccountIneligibilityReason | null {
  if (!acc.enabled) return 'disabled'
  if (isAccountCriticalAuth(acc)) return 'auth'
  if (family === 'argon' && !accountHasArgon(acc, pool, pool?.catalogForAccount?.(acc.id))) return 'unsupported'
  if (model && pool?.isModelSupported && !pool.isModelSupported(acc, model)) return 'model-unsupported'
  const cd = effectiveFamilyCooldown(acc, family)
  if (cd && cd.cooldownUntil > now) return 'cooldown'
  if (model) { const mcd = acc.modelCooldowns?.[baseModelSlug(model)]; if (mcd && mcd.cooldownUntil > now) return 'model-cooldown' }
  return isQuotaBenched(acc, family, now, model) ? 'quota' : null
}

export function findPinnedCandidate(candidates: readonly ManagedAccount[], activeAccountIds: Partial<Record<ModelFamily, string>> | undefined, family: ModelFamily): ManagedAccount | undefined {
  const directId = activeAccountIds?.[family]
  if (directId) { const direct = candidates.find((a) => a.id === directId); if (direct) return direct }
  const peerFam = family === 'argon' ? 'google' : family === 'google' ? 'argon' : undefined
  const peerId = peerFam ? activeAccountIds?.[peerFam] : undefined
  if (!peerId) return undefined
  const peer = candidates.find((a) => a.id === peerId)
  return peer && argonSharesGoogleGroup(peer) ? peer : undefined
}

export function pickEligibleAccount(accounts: readonly ManagedAccount[], pool: DedicatedGroupSource | null | undefined, input: { family: ModelFamily; model?: string; quotaModel?: string; avoid?: readonly string[]; activeId?: string; now: number }): ManagedAccount | null {
  const skip = new Set(input.avoid ?? [])
  const candidates = accounts.filter((acc) => !skip.has(acc.id) && explainIneligibility(acc, input.family, input.now, pool, input.model) === null && (!input.quotaModel || isModelQuotaClear(acc, input.family, input.quotaModel, input.now)))
  if (!candidates.length) return null
  return candidates.find((acc) => acc.id === input.activeId) ?? orderByExpiry(accounts, candidates, input.family, input.activeId, input.now)[0] ?? null
}

export function isModelQuotaClear(acc: ManagedAccount, family: ModelFamily, model: string, now: number): boolean {
  if (!model.trim()) return true
  const mcd = acc.modelCooldowns?.[baseModelSlug(model)]
  return !(mcd && mcd.cooldownUntil > now) && !isQuotaBenched(acc, family, now, model)
}

export const isAccountEligible = (acc: ManagedAccount, family: ModelFamily, now: number, pool?: DedicatedGroupSource | null, model?: string): boolean =>
  explainIneligibility(acc, family, now, pool, model) === null

const RESET_COHORT_TOLERANCE_MS = 5 * 60_000

export function nextQuotaResetAt(acc: ManagedAccount, family: ModelFamily): number {
  const q = effectiveFamilyQuota(acc, family)
  const stamps = [q?.resetTime, q?.weeklyResetTime].filter((v): v is string => typeof v === 'string' && v !== '').map((v) => Date.parse(v)).filter((t) => !Number.isNaN(t))
  return stamps.length ? Math.min(...stamps) : Number.NaN
}

export function cyclicDistance(accounts: readonly ManagedAccount[], fromId: string | undefined, id: string): number {
  const idx = accounts.findIndex((a) => a.id === id)
  if (idx === -1) return Number.MAX_SAFE_INTEGER
  if (fromId === undefined) return idx
  const start = accounts.findIndex((a) => a.id === fromId)
  return start === -1 ? idx : (idx - start + accounts.length) % accounts.length
}

function candidateSurplusScore(q: FamilyQuotaInfo | undefined, now: number): number | null {
  if (!q) return null
  const scores: number[] = []
  if (typeof q.weeklyFraction === 'number') scores.push(computeQuotaPacing(q.weeklyFraction, q.weeklyResetTime, WEEKLY_WINDOW_MS, now).surplus)
  if (typeof q.remainingFraction === 'number') scores.push(computeQuotaPacing(q.remainingFraction, q.resetTime, FIVE_HOUR_WINDOW_MS, now).surplus)
  return scores.length ? Math.min(...scores) : null
}

export function orderByExpiry(accounts: readonly ManagedAccount[], candidates: readonly ManagedAccount[], family: ModelFamily, fromId: string | undefined, now: number, authStrikes?: ReadonlyMap<string, number>): ManagedAccount[] {
  const bucket = (iso: string | undefined): number => {
    const ms = iso ? Date.parse(iso) : Number.NaN
    return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : Math.round(Math.max(0, ms - now) / RESET_COHORT_TOLERANCE_MS)
  }
  return candidates
    .map((acc, index) => {
      const q = effectiveFamilyQuota(acc, family), surplus = candidateSurplusScore(q, now)
      return { acc, index, weeklyBucket: bucket(q?.weeklyResetTime), fiveHourBucket: bucket(q?.resetTime), failures: (effectiveFamilyCooldown(acc, family)?.consecutiveFailures ?? 0) + (authStrikes?.get(acc.id) ?? 0), surplusBucket: surplus !== null ? Math.round(surplus * 20) : null }
    })
    .sort((a, b) => {
      if (a.weeklyBucket !== b.weeklyBucket) return a.weeklyBucket - b.weeklyBucket
      if (a.fiveHourBucket !== b.fiveHourBucket) return a.fiveHourBucket - b.fiveHourBucket
      if (a.failures !== b.failures) return a.failures - b.failures
      if (a.surplusBucket !== null && b.surplusBucket !== null && a.surplusBucket !== b.surplusBucket) return b.surplusBucket - a.surplusBucket
      const da = cyclicDistance(accounts, fromId, a.acc.id), db = cyclicDistance(accounts, fromId, b.acc.id)
      return da !== db ? da - db : a.index - b.index
    })
    .map((e) => e.acc)
}

export function resolveEligibleActiveAccountId(accounts: readonly ManagedAccount[], activeAccountIds: Partial<Record<ModelFamily, string>> | undefined, family: ModelFamily, pool?: DedicatedGroupSource | null, now = Date.now(), model?: string): string | undefined {
  const candidates = accounts.filter((acc) => isAccountEligible(acc, family, now, pool, model))
  if (!candidates.length) return undefined
  const pinned = findPinnedCandidate(candidates, activeAccountIds, family)
  if (pinned) return pinned.id
  return orderByExpiry(accounts, candidates, family, resolveFamilyPinnedId(accounts, activeAccountIds, family), now)[0]?.id
}
