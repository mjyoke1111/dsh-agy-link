import { argonSharesGoogleGroup, modelFamilyOf, resolveFamilyPinnedId, type AccountPoolData, type ManagedAccount, type ModelFamily } from './pool-types.ts'
import { isFamilyCooling, QUOTA_FAMILIES, type QuotaFamily } from './quota-bench.ts'

export type SessionViewSource = 'session' | 'predicted' | 'none'
export type SessionQuotaWindow = 'five-hour' | 'weekly' | 'none'
export interface SessionView {
  model: string; family: ModelFamily | null; accountId: string | null; alias: string; email: string
  defaultAlias: boolean; systemHome: boolean; source: SessionViewSource
  percent: number | null; window: SessionQuotaWindow; stale: boolean; cooling: boolean; eligible: boolean
}

export const EMPTY_SESSION_VIEW: SessionView = {
  model: '', family: null, accountId: null, alias: '', email: '', defaultAlias: false, systemHome: false,
  source: 'none', percent: null, window: 'none', stale: false, cooling: false, eligible: false,
}

const asQuotaFamily = (f: ModelFamily): QuotaFamily | null => ((QUOTA_FAMILIES as readonly string[]).includes(f) ? (f as QuotaFamily) : null)
const fraction = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v * 100))) : null)

function familyReading(acc: ManagedAccount | undefined, family: QuotaFamily, now: number): { percent: number | null; window: SessionQuotaWindow; stale: boolean; resetAt: string | undefined } {
  const dedicatedArgon = family === 'argon' && acc?.quotas?.argon !== undefined
  const info = acc?.quotas?.[family] ?? (family === 'argon' && argonSharesGoogleGroup(acc) ? acc?.quotas?.google : undefined)
  if (!info) return { percent: null, window: 'none', stale: false, resetAt: undefined }
  const five = fraction(info.remainingFraction), weekly = fraction(info.weeklyFraction)
  const staleOf = (resetAt: string | undefined, pct: number | null): boolean => {
    if (pct === null || pct >= 100 || resetAt === undefined) return false
    const at = Date.parse(resetAt)
    return Number.isFinite(at) && at <= now
  }
  if (!dedicatedArgon && five !== null) return { percent: five, window: 'five-hour', stale: staleOf(info.resetTime, five), resetAt: info.resetTime }
  return { percent: weekly, window: weekly !== null ? 'weekly' : 'none', stale: staleOf(info.weeklyResetTime, weekly), resetAt: info.weeklyResetTime }
}

export function buildSessionView(input: { poolData?: AccountPoolData; accounts: readonly ManagedAccount[]; model: string; stickyAccountId?: string; now?: number }): SessionView {
  const model = (input.model ?? '').trim()
  const family = model ? asQuotaFamily(modelFamilyOf(model)) : null
  if (family === null) return { ...EMPTY_SESSION_VIEW, model }
  const now = input.now ?? Date.now(), poolData = input.poolData
  const pinnedId = resolveFamilyPinnedId(input.accounts, poolData?.activeAccountIds, family)
  const resolvedId = poolData?.resolvedActiveAccountIds?.[family] ?? pinnedId
  const sticky = input.stickyAccountId ? input.accounts.find((a) => a.id === input.stickyAccountId) : undefined
  const accountId = sticky?.id ?? resolvedId ?? null
  const acc = accountId === null ? undefined : input.accounts.find((a) => a.id === accountId)
  if (!acc) return { ...EMPTY_SESSION_VIEW, model, family, source: 'none' }
  const source: SessionViewSource = sticky !== undefined || (pinnedId !== undefined && pinnedId === resolvedId) ? 'session' : 'predicted'
  const reading = familyReading(acc, family, now)
  return {
    model, family, accountId: acc.id, alias: acc.alias ?? '', email: acc.email ?? '',
    defaultAlias: acc.defaultAlias === true, systemHome: acc.systemHome === true, source,
    percent: reading.percent, window: reading.window, stale: reading.stale,
    cooling: isFamilyCooling(acc, family, now), eligible: acc.enabled === true,
  }
}
