export function formatTokens(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n) || n < 0) return '—'
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) return (n / 1000).toFixed(n < 10_000 ? 1 : 0) + 'k'
  return (n / 1_000_000).toFixed(1) + 'M'
}
export function formatDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return Math.max(1, Math.round(ms)) + 'ms'
  const s = ms / 1000
  if (s < 60) return (Math.round(s * 10) / 10).toFixed(s < 10 ? 1 : 0) + 's'
  const m = Math.floor(s / 60)
  return m < 60 ? `${m}m ${String(Math.round(s % 60)).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}
export function contextPercent(used: number | undefined, size: number | undefined): number | undefined {
  if (used === undefined || size === undefined || !Number.isFinite(used) || !Number.isFinite(size) || size <= 0) return undefined
  return Math.max(0, Math.min(100, (used / size) * 100))
}
