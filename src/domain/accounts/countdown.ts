import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { statSafe } from '../../common/fast-io.ts'
import { effectiveFamilyCooldown, effectiveFamilyQuota, type ManagedAccount, type ModelFamily } from '../../common/pool-types.ts'
import { effectiveQuotaGateClearedAt, isAccountCriticalAuth } from '../../common/quota-bench.ts'
import { LOW_QUOTA_5H, LOW_QUOTA_WEEKLY, nextQuotaResetAt } from './selection.ts'

export function earliestResetCountdown(accounts: readonly ManagedAccount[], family: ModelFamily, now = Date.now()): number | null {
  let earliest: number | null = null
  for (const acc of accounts) {
    if (!acc.enabled) continue
    const cd = effectiveFamilyCooldown(acc, family)
    if (cd && cd.cooldownUntil > now && (earliest === null || cd.cooldownUntil < earliest)) earliest = cd.cooldownUntil
  }
  return earliest !== null ? Math.max(0, earliest - now) : null
}

export function earliestAvailableCountdown(accounts: readonly ManagedAccount[], family: ModelFamily, now = Date.now()): number | null {
  let earliest: number | null = null
  const bump = (at: number | null): void => { if (at !== null && !Number.isNaN(at) && at > now && (earliest === null || at < earliest)) earliest = at }
  for (const acc of accounts) {
    if (!acc.enabled || isAccountCriticalAuth(acc)) continue
    const cd = effectiveFamilyCooldown(acc, family)
    if (cd && cd.cooldownUntil > now) bump(cd.cooldownUntil)
    const q = effectiveFamilyQuota(acc, family)
    if (!q) continue
    const clearedAt = effectiveQuotaGateClearedAt(acc, family)
    if (clearedAt !== undefined && (q.updatedAt ?? 0) <= clearedAt) continue
    const drained5h = typeof q.remainingFraction === 'number' && q.remainingFraction <= LOW_QUOTA_5H && typeof q.resetTime === 'string' && Date.parse(q.resetTime) > now
    const drainedWeekly = typeof q.weeklyFraction === 'number' && q.weeklyFraction <= LOW_QUOTA_WEEKLY && typeof q.weeklyResetTime === 'string' && Date.parse(q.weeklyResetTime) > now
    if (drained5h || drainedWeekly) bump(nextQuotaResetAt(acc, family))
  }
  return earliest !== null ? Math.max(0, (earliest as number) - now) : null
}

export function sweepOldAgyLogs(accounts: readonly ManagedAccount[], systemHome: string, maxDays = 7, now = Date.now(), extraLogDirs: readonly string[] = []): number {
  const maxAgeMs = Math.max(1, maxDays) * 86_400_000
  let removed = 0
  const dirs = [join(systemHome, '.gemini', 'antigravity-cli', 'log'), ...accounts.filter((a) => a.dir).map((a) => join(a.dir, '.gemini', 'antigravity-cli', 'log')), ...extraLogDirs]
  for (const logDir of dirs) {
    if (!statSafe(logDir)?.isDirectory()) continue
    try {
      for (const f of readdirSync(logDir)) {
        if (!f.endsWith('.log') || (!f.startsWith('cli-') && !f.startsWith('acp-'))) continue
        const fp = join(logDir, f), st = statSafe(fp)
        if (st && now - st.mtimeMs > maxAgeMs) { try { rmSync(fp, { force: true }); removed++ } catch {} }
      }
    } catch {}
  }
  return removed
}
