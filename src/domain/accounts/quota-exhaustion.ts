import { effectiveQuotaGateClearedAt, LOW_QUOTA_5H, LOW_QUOTA_WEEKLY } from '../../common/quota-bench.ts'
import type { FamilyQuotaInfo, ManagedAccount, ModelFamily } from '../../common/pool-types.ts'

const windowExhausted = (fraction: number | undefined, resetTime: string | undefined, floor: number, now: number): boolean =>
  typeof fraction === 'number' && fraction <= floor && (!resetTime || Number.isNaN(Date.parse(resetTime)) || Date.parse(resetTime) > now)

export function freshlyExhaustedFamilies(acc: Pick<ManagedAccount, 'quotaGateClearedAt'> & Partial<Pick<ManagedAccount, 'quotas'>>, quotas: Partial<Record<ModelFamily, FamilyQuotaInfo>>, now: number): ModelFamily[] {
  const out: ModelFamily[] = []
  for (const [famKey, info] of Object.entries(quotas) as [ModelFamily, FamilyQuotaInfo][]) {
    if (!info) continue
    if (!windowExhausted(info.remainingFraction, info.resetTime, LOW_QUOTA_5H, now) && !windowExhausted(info.weeklyFraction, info.weeklyResetTime, LOW_QUOTA_WEEKLY, now)) continue
    const clearedAt = effectiveQuotaGateClearedAt(acc as ManagedAccount, famKey)
    if (!(clearedAt !== undefined && (info.updatedAt ?? 0) <= clearedAt)) out.push(famKey)
  }
  return out
}
