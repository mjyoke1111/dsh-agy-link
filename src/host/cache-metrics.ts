// Process-wide daily cache-hit and cold-start attribution counters for ACP transport.
import type { CacheMissReason, CacheTurnStats } from '../features/acp/cache-stats.ts'

export interface CacheTurnSample {
  at: number; reason: CacheMissReason; stats: CacheTurnStats | null; sessionKey?: string; model?: string
}
export interface CacheBucket {
  date: string; turns: number; coldTurns: number; promptTokens: number; cacheReadTokens: number
  hitPercent: number | null; reasons: Partial<Record<CacheMissReason, number>>
}
export interface CacheMetricsSnapshot {
  today: CacheBucket; days: CacheBucket[]; last: CacheTurnSample | null; lastBySession: Record<string, CacheTurnSample>
}

const KEEP_DAYS = 14
const MAX_SESSIONS = 64

export function dayKey(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const emptyBucket = (date: string): CacheBucket =>
  ({ date, turns: 0, coldTurns: 0, promptTokens: 0, cacheReadTokens: 0, hitPercent: null, reasons: {} })

export class CacheMetrics {
  private readonly buckets = new Map<string, CacheBucket>()
  private last: CacheTurnSample | null = null
  private readonly bySession = new Map<string, CacheTurnSample>()

  record(sample: CacheTurnSample): void {
    this.last = sample
    if (sample.sessionKey) {
      this.bySession.set(sample.sessionKey, sample)
      if (this.bySession.size > MAX_SESSIONS) {
        const oldest = this.bySession.keys().next().value
        if (oldest !== undefined) this.bySession.delete(oldest)
      }
    }
    const key = dayKey(sample.at)
    let bucket = this.buckets.get(key)
    if (!bucket) { bucket = emptyBucket(key); this.buckets.set(key, bucket) }
    bucket.turns++
    if (sample.reason !== 'none') bucket.coldTurns++
    bucket.reasons[sample.reason] = (bucket.reasons[sample.reason] ?? 0) + 1
    if (sample.stats !== null) {
      bucket.promptTokens += sample.stats.contextTokens
      bucket.cacheReadTokens += sample.stats.cacheReadTokens
      bucket.hitPercent = bucket.promptTokens > 0 ? Math.min(100, (bucket.cacheReadTokens / bucket.promptTokens) * 100) : null
    }
    if (this.buckets.size > KEEP_DAYS) {
      const keepFrom = dayKey(sample.at - (KEEP_DAYS - 1) * 86_400_000)
      for (const k of this.buckets.keys()) if (k < keepFrom) this.buckets.delete(k)
    }
  }

  snapshot(now: number = Date.now()): CacheMetricsSnapshot {
    const todayKey = dayKey(now)
    const days = [...this.buckets.values()].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, KEEP_DAYS)
    return { today: this.buckets.get(todayKey) ?? emptyBucket(todayKey), days, last: this.last, lastBySession: Object.fromEntries(this.bySession) }
  }

  reset(): void { this.buckets.clear(); this.bySession.clear(); this.last = null }
}

export const cacheMetrics = new CacheMetrics()

const pct = (v: number | null): string => (v === null ? 'n/a' : v.toFixed(1) + '%')

function reasonText(bucket: CacheBucket): string {
  const entries = Object.entries(bucket.reasons).filter(([, n]) => (n ?? 0) > 0).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
  return entries.length === 0 ? '—' : entries.map(([k, n]) => `${k}×${n}`).join(' ')
}

export function formatCacheBucket(bucket: CacheBucket): string {
  return `${bucket.date}: ${bucket.turns} ${bucket.turns === 1 ? 'turn' : 'turns'}, ${bucket.coldTurns} cold, hit ${pct(bucket.hitPercent)} (cr ${bucket.cacheReadTokens} / prompt ${bucket.promptTokens}) · ${reasonText(bucket)}`
}

export function formatCacheReport(snap: CacheMetricsSnapshot): string[] {
  const lines = ['**Cache Hit / Cold-Start Attribution (by local day)**', '- Today: ' + formatCacheBucket(snap.today)]
  const prior = snap.days.filter((d) => d.date !== snap.today.date).slice(0, 6)
  if (prior.length > 0) {
    lines.push('- Prior days:')
    for (const b of prior) lines.push('  - ' + formatCacheBucket(b))
  }
  if (snap.last !== null) {
    const s = snap.last.stats
    lines.push('- Last turn: ' + (s === null
      ? 'no usage sample'
      : `hit ${pct(s.hitPercent)} · ctx ${s.contextTokens} · in ${s.inputTokens} · cr ${s.cacheReadTokens} · out ${s.outputTokens}`) + ' · reason=' + snap.last.reason)
  }
  if (snap.today.turns === 0) lines.push('- No data yet: run an Antigravity turn and check again.')
  return lines
}
