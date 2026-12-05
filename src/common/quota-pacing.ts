export const FIVE_HOUR_WINDOW_MS = 5 * 3_600_000
export const WEEKLY_WINDOW_MS = 7 * 24 * 3_600_000
export type QuotaPaceStatus = 'unknown' | 'unactivated' | 'reset' | 'surplus' | 'on_track' | 'burning_fast'
export interface QuotaPacing { status: QuotaPaceStatus; timeRemainingFraction: number; elapsedFraction: number; surplus: number; burnMultiplier: number }

const flat = (status: QuotaPaceStatus): QuotaPacing => ({ status, timeRemainingFraction: 1, elapsedFraction: 0, surplus: 0, burnMultiplier: 1 })

export function computeQuotaPacing(remainingFraction: number | undefined, resetTimeIso: string | undefined, windowMs: number, now = Date.now(), options?: { unactivated?: boolean }): QuotaPacing {
  if (typeof remainingFraction !== 'number' || !Number.isFinite(remainingFraction) || windowMs <= 0) return flat('unknown')
  const q = Math.max(0, Math.min(1, remainingFraction))
  if (options?.unactivated && q >= 0.999) return flat('unactivated')
  if (!resetTimeIso) return flat(q >= 0.999 ? 'unactivated' : 'unknown')
  const resetMs = Date.parse(resetTimeIso)
  if (Number.isNaN(resetMs)) return flat('unknown')
  const diffMs = resetMs - now
  if (diffMs <= 0) return { status: 'reset', timeRemainingFraction: 0, elapsedFraction: 1, surplus: q, burnMultiplier: 0 }
  const timeRemainingFraction = Math.max(0, Math.min(1, diffMs / windowMs))
  const elapsedFraction = 1 - timeRemainingFraction, surplus = q - timeRemainingFraction
  const burnMultiplier = elapsedFraction >= 0.02 ? Math.max(0, 1 - q) / elapsedFraction : 1
  const status: QuotaPaceStatus = elapsedFraction >= 0.04 && surplus <= -0.15 ? 'burning_fast' : surplus >= 0.15 ? 'surplus' : 'on_track'
  return { status, timeRemainingFraction, elapsedFraction, surplus, burnMultiplier }
}
