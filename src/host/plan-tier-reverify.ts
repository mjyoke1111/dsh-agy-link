export const ACP_TIER_REVERIFY_MS = 24 * 60 * 60_000

export interface PlanTierReverify {
  (accountId: string): boolean
  markVerified(accountId: string): void
  forget(accountId: string): void
}

export function createPlanTierReverify(now: () => number = Date.now, windowMs = ACP_TIER_REVERIFY_MS): PlanTierReverify {
  const verifiedAt = new Map<string, number>()
  const isDue = (id: string): boolean => { const at = verifiedAt.get(id); return at === undefined || now() - at >= windowMs }
  return Object.assign(isDue, {
    markVerified: (id: string) => { verifiedAt.set(id, now()) },
    forget: (id: string) => { verifiedAt.delete(id) },
  })
}
