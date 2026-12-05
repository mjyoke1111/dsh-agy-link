import type { StreamChunk } from '@deepseek-ai/dsh-llm'

export const STATUS_NOTICE_BLOCK_INDEX = -1

export function describePoolResetWait(resetInMs: number, capMs: number, waitedMs: number): string {
  const secs = (ms: number): number => Math.max(0, Math.ceil(ms / 1000))
  return `[agy] Antigravity pool is drained: waiting for the next quota/cooldown reset (~${secs(resetInMs)}s left, cap ${secs(capMs)}s, waited ${secs(waitedMs)}s). It starts by itself after the reset; press Stop to cancel.`
}

export async function* awaitWithNotices<T>(
  work: Promise<T>,
  opts: { intervalMs: number; escalate?: number; maxIntervalMs?: number; notice: (elapsedMs: number) => string },
): AsyncGenerator<StreamChunk, T, void> {
  const base = opts.intervalMs > 0 ? opts.intervalMs : 30_000
  const escalate = opts.escalate !== undefined && opts.escalate > 1 ? opts.escalate : 1
  const maxInterval = opts.maxIntervalMs !== undefined && opts.maxIntervalMs > base ? opts.maxIntervalMs : base * 100
  let intervalMs = base, pendingNotices = 0
  const startedAt = Date.now()
  type Settled = { ok: true; value: T } | { ok: false; error: unknown }
  let settled: Settled | null = null, wake: (() => void) | null = null, timer: NodeJS.Timeout | null = null
  const ping = (): void => { const r = wake; wake = null; r?.() }
  void work.then(
    (value) => { if (settled === null) { settled = { ok: true, value }; ping() } },
    (error) => { if (settled === null) { settled = { ok: false, error }; ping() } },
  )
  const arm = (): void => {
    if (timer !== null || settled !== null) return
    timer = setTimeout(() => { timer = null; pendingNotices++; intervalMs = Math.min(Math.round(intervalMs * escalate), maxInterval); ping() }, intervalMs)
    timer.unref?.()
  }
  try {
    arm()
    for (;;) {
      if (settled !== null) break
      if (pendingNotices > 0) {
        pendingNotices--
        const text = opts.notice(Date.now() - startedAt)
        if (text.trim() !== '') yield { type: 'reasoning-delta', index: STATUS_NOTICE_BLOCK_INDEX, text: text + '\n' }
        arm()
        continue
      }
      await new Promise<void>((resolve) => { wake = resolve })
    }
  } finally {
    if (timer !== null) { clearTimeout(timer); timer = null }
  }
  const done = settled as Settled | null
  if (done === null) throw new Error('awaitWithNotices lost its completion signal')
  if (done.ok) return done.value
  throw done.error
}
