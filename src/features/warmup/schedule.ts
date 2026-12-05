export interface ResetObservation { resetTimeIso: string; observedAtMs: number; remainingFraction: number }

const SLIDING_DRIFT_TOLERANCE_MS = 5_000
const MIN_OBSERVATION_GAP_MS = 5_000
export const DAILY_JITTER_MAX_MINUTES = 20

export function detectSlidingIdleReset(prev: ResetObservation | undefined, curr: ResetObservation): boolean {
  if (!prev || prev.remainingFraction < 0.999 || curr.remainingFraction < 0.999) return false
  const obsDelta = curr.observedAtMs - prev.observedAtMs
  if (obsDelta < MIN_OBSERVATION_GAP_MS) return false
  const r1 = Date.parse(prev.resetTimeIso), r2 = Date.parse(curr.resetTimeIso)
  if (Number.isNaN(r1) || Number.isNaN(r2)) return false
  const resetDelta = r2 - r1
  return resetDelta > 0 && Math.abs(resetDelta - obsDelta) <= SLIDING_DRIFT_TOLERANCE_MS
}

function parseHHMM(raw: string): { hour: number; minute: number } | null {
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})$/)
  if (!m) return null
  const hour = Number.parseInt(m[1]!, 10), minute = Number.parseInt(m[2]!, 10)
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 ? { hour, minute } : null
}

function localPartsInTimezone(now: number, timezone: string): { dayKey: string; hour: number; minute: number } {
  const date = new Date(now), tz = timezone.trim()
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      ...(tz ? { timeZone: tz } : {}),
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date)
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00'
    return { dayKey: `${get('year')}-${get('month')}-${get('day')}`, hour: Number.parseInt(get('hour'), 10) || 0, minute: Number.parseInt(get('minute'), 10) || 0 }
  } catch {
    return {
      dayKey: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
      hour: date.getHours(), minute: date.getMinutes(),
    }
  }
}

export const localDayKey = (now: number, timezone: string): string => localPartsInTimezone(now, timezone).dayKey

export function dailyJitterMinutes(dayKey: string): number {
  let hash = 0
  for (let i = 0; i < dayKey.length; i++) hash = (hash * 31 + dayKey.charCodeAt(i)) % 1_000_003
  return hash % (DAILY_JITTER_MAX_MINUTES + 1)
}

export function isDailyScheduleDue(opts: { dailyTime: string; timezone: string; now: number; lastFiredDayKey: string | null }): { due: boolean; dayKey: string } {
  const parsed = parseHHMM(opts.dailyTime)
  if (!parsed) return { due: false, dayKey: '' }
  const cur = localPartsInTimezone(opts.now, opts.timezone)
  if (opts.lastFiredDayKey === cur.dayKey) return { due: false, dayKey: cur.dayKey }
  const targetMin = Math.min(24 * 60 - 1, parsed.hour * 60 + parsed.minute + dailyJitterMinutes(cur.dayKey))
  return { due: cur.hour * 60 + cur.minute >= targetMin, dayKey: cur.dayKey }
}

export function isIntervalScheduleDue(opts: { intervalHours: number; now: number; lastRunAt: number | null }): boolean {
  if (!Number.isFinite(opts.intervalHours) || opts.intervalHours <= 0) return false
  return opts.lastRunAt === null || opts.now - opts.lastRunAt >= opts.intervalHours * 3600_000
}
