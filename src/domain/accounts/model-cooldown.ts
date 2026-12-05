import { baseModelSlug, type FamilyCooldownState, type ManagedAccount } from '../../common/pool-types.ts'
import { isModelScopedQuotaFailure, parseResetDurationMs } from '../../common/types.ts'

export interface CooldownBudget { defaultCooldownMs: number; maxCooldownMs: number }

export function cooldownUntilFor(budget: CooldownBudget, failures: number, reason: string, serverResetTime?: string, now = Date.now()): number {
  const parsedDuration = parseResetDurationMs(serverResetTime || reason)
  if (serverResetTime && !parsedDuration) {
    const parsed = Date.parse(serverResetTime)
    return !Number.isNaN(parsed) && parsed > now ? parsed + 10_000 : now + Math.min(budget.defaultCooldownMs * failures, budget.maxCooldownMs)
  }
  return parsedDuration && parsedDuration > 0 ? now + parsedDuration + 10_000 : now + Math.min(budget.defaultCooldownMs * failures, budget.maxCooldownMs)
}

export function applyModelFailure(acc: ManagedAccount, model: string, reason: string, serverResetTime: string | undefined, budget: CooldownBudget, now = Date.now()): FamilyCooldownState | null {
  const key = baseModelSlug(model)
  if (!key) return null
  acc.modelCooldowns ??= {}
  const failures = (acc.modelCooldowns[key]?.consecutiveFailures ?? 0) + 1
  return (acc.modelCooldowns[key] = { cooldownUntil: cooldownUntilFor(budget, failures, reason, serverResetTime, now), reason, consecutiveFailures: failures, recordedAt: now })
}

export const hasModelCooldown = (acc: ManagedAccount, model: string, now = Date.now()): boolean => {
  const key = baseModelSlug(model), cd = key ? acc.modelCooldowns?.[key] : undefined
  return Boolean(cd && cd.cooldownUntil > now)
}

export function clearModelCooldown(acc: ManagedAccount, model: string): boolean {
  const key = baseModelSlug(model)
  if (!key || acc.modelCooldowns?.[key] === undefined) return false
  delete acc.modelCooldowns[key]
  return true
}

export function dropLegacyModelScopedFamilyCooldowns(accounts: readonly ManagedAccount[]): number {
  let dropped = 0
  for (const acc of accounts) {
    if (!acc.cooldowns) continue
    for (const family of Object.keys(acc.cooldowns) as Array<keyof typeof acc.cooldowns>) {
      const cd = acc.cooldowns[family]
      if (cd && isModelScopedQuotaFailure(cd.reason)) { delete acc.cooldowns[family]; dropped += 1 }
    }
  }
  return dropped
}
