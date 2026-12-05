export const SLOT_HANDOFF_TIMEOUT_MS = 45_000

export interface SlotHandoff { onFirstEvent(): void; dispose(): void; cancel?(): void; released(): boolean; timedOut(): boolean }

export function armSlotHandoff(opts: { release: () => void; timeoutMs?: number; log?: (msg: string) => void }): SlotHandoff {
  const timeoutMs = opts.timeoutMs !== undefined && opts.timeoutMs > 0 ? opts.timeoutMs : SLOT_HANDOFF_TIMEOUT_MS
  const log = opts.log ?? ((): void => {})
  let done = false, byTimeout = false, timer: NodeJS.Timeout | null = null
  const clear = (): void => { if (timer !== null) { clearTimeout(timer); timer = null } }
  const fire = (reason: 'first-event' | 'timeout' | 'run-end'): void => {
    if (done) return
    done = true; clear()
    try { opts.release() } catch {}
    if (reason !== 'first-event') log('[agy-link] credential slot handed back at ' + reason + ' (no first event yet)')
  }
  timer = setTimeout(() => {
    timer = null
    if (done) return
    byTimeout = true
    log('[agy-link] credential slot held for ' + Math.round(timeoutMs / 1000) + 's without a first event — handing it back so other sessions are not blocked')
    fire('timeout')
  }, timeoutMs)
  timer.unref?.()
  return {
    onFirstEvent: () => fire('first-event'),
    dispose: () => fire('run-end'),
    cancel: () => { if (!done) { done = true; clear() } },
    released: () => done,
    timedOut: () => byTimeout,
  }
}
