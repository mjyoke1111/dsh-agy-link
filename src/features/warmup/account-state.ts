import type { ManagedAccount, ModelFamily } from '../../common/pool-types.ts'
import type { WarmupAccountState } from '../../common/warmup-types.ts'
import { FOUR_HOURS_MS, isWarmupFamilyActive, SIX_DAYS_MS } from './policy.ts'

const FIVE_H_MS = 5 * 3_600_000
const SEVEN_D_MS = 7 * 24 * 3_600_000
const SLIDING_IDLE_TOLERANCE_MS = 2 * 60_000
const TWENTY_FOUR_HOURS_MS = 24 * 3_600_000
const FAMILIES: readonly ModelFamily[] = ['google', 'argon', 'anthropic', 'openai']

export interface AccountWarmupOutcome { status: 'ok' | 'skipped' | 'failed'; at: number; error?: string; skipReason?: string }

export function summarizeAccountOutcome(results: readonly { skipped?: boolean; success?: boolean; error?: string; skipReason?: string }[], at: number): AccountWarmupOutcome | undefined {
  if (!results.length) return undefined
  const failed = results.find((r) => !r.skipped && !r.success)
  if (failed) return { status: 'failed', at, ...(failed.error ? { error: failed.error } : {}) }
  if (results.some((r) => !r.skipped && r.success)) return { status: 'ok', at }
  const skipped = results.find((r) => r.skipped)
  return skipped ? { status: 'skipped', at, ...(skipped.skipReason ? { skipReason: skipped.skipReason } : {}) } : undefined
}

function isWindowSlidingIdle(
  fraction: number | undefined, resetIso: string | undefined, updatedAt: number | undefined,
  windowMs: number, cooldownMs: number, historyKey: string,
  slidingIdleKeys: ReadonlySet<string>, historyEntries: ReadonlyMap<string, number>, now: number,
): boolean {
  if (typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction < 0.999) return false
  if (slidingIdleKeys.has(historyKey) || !resetIso) return true
  const resetTs = Date.parse(resetIso)
  if (!Number.isFinite(resetTs)) return true
  const anchor = typeof updatedAt === 'number' && Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : now
  if (resetTs - anchor >= windowMs - SLIDING_IDLE_TOLERANCE_MS) {
    const last = historyEntries.get(historyKey)
    return last === undefined || now - last >= cooldownMs
  }
  return false
}

function unactivatedWindowsForAccount(account: ManagedAccount, slidingIdleKeys: ReadonlySet<string>, historyEntries: ReadonlyMap<string, number>, now: number, catalogModels?: readonly { id: string }[]): string[] {
  const id = account.email || account.id, out: string[] = []
  for (const fam of FAMILIES) {
    if (!isWarmupFamilyActive(account, fam, catalogModels)) continue
    const q = account.quotas?.[fam]
    if (!q) continue
    if (isWindowSlidingIdle(q.remainingFraction, q.resetTime, q.updatedAt, FIVE_H_MS, FOUR_HOURS_MS, `${id}:${fam}:5h`, slidingIdleKeys, historyEntries, now)) out.push(`${fam}:5h`)
    if (isWindowSlidingIdle(q.weeklyFraction, q.weeklyResetTime, q.updatedAt, SEVEN_D_MS, SIX_DAYS_MS, `${id}:${fam}:weekly`, slidingIdleKeys, historyEntries, now)) out.push(`${fam}:weekly`)
  }
  return out
}

function historyDerivedOutcome(account: ManagedAccount, historyEntries: ReadonlyMap<string, number>, now: number, catalogModels?: readonly { id: string }[]): AccountWarmupOutcome | undefined {
  const prefix = `${account.email || account.id}:`
  let latestOk: number | undefined, latestFail: number | undefined
  for (const [key, ts] of historyEntries.entries()) {
    if (!key.startsWith(prefix)) continue
    const suffix = key.slice(prefix.length)
    if (suffix.endsWith(':parked') || suffix.includes(':parked:') || suffix.endsWith(':failed')) {
      const fam = suffix.split(':')[0] as ModelFamily
      if (FAMILIES.includes(fam) && !isWarmupFamilyActive(account, fam, catalogModels)) continue
      if (now - ts < TWENTY_FOUR_HOURS_MS && (latestFail === undefined || ts > latestFail)) latestFail = ts
    } else if (now - ts < SEVEN_D_MS && (latestOk === undefined || ts > latestOk)) latestOk = ts
  }
  if (latestFail !== undefined && (latestOk === undefined || latestFail >= latestOk)) return { status: 'failed', at: latestFail }
  return latestOk !== undefined && now - latestOk < TWENTY_FOUR_HOURS_MS ? { status: 'ok', at: latestOk } : undefined
}

export function deriveWarmupAccountStates(params: {
  accounts: readonly ManagedAccount[]
  slidingIdleKeys: ReadonlySet<string>
  historyEntries: ReadonlyMap<string, number>
  outcomes: ReadonlyMap<string, AccountWarmupOutcome>
  catalogModelsFor?: (accountId: string) => readonly { id: string }[] | undefined
  now?: number
}): Record<string, WarmupAccountState> {
  const { accounts, slidingIdleKeys, historyEntries, outcomes, catalogModelsFor, now = Date.now() } = params
  const states: Record<string, WarmupAccountState> = {}
  for (const acc of accounts) {
    const cat = catalogModelsFor?.(acc.id)
    const unactivated = unactivatedWindowsForAccount(acc, slidingIdleKeys, historyEntries, now, cat)
    const outcome = outcomes.get(acc.id) ?? historyDerivedOutcome(acc, historyEntries, now, cat)
    if (!unactivated.length && !outcome) continue
    states[acc.id] = {
      ...(unactivated.length ? { unactivatedWindows: unactivated } : {}),
      ...(outcome ? { lastStatus: outcome.status, lastAt: outcome.at, ...(outcome.error ? { lastError: outcome.error } : {}), ...(outcome.skipReason ? { skipReason: outcome.skipReason } : {}) } : {}),
    }
  }
  return states
}
