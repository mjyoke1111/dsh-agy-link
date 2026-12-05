import { AbortedWaitError, WaitTimeoutError } from './errors.ts'

export class AsyncMutex {
  private holders = 0
  private readonly queue: Array<() => void> = []

  get pending(): number { return this.holders + this.queue.length }
  get waiting(): number { return this.queue.length }

  async acquire(opts: { signal?: AbortSignal; timeoutMs?: number; pollMs?: number; shouldProceed?: () => boolean } = {}): Promise<() => void> {
    const signal = opts.signal
    if (signal?.aborted) throw new AbortedWaitError('aborted before mutex acquisition')
    if (this.holders < 1 && this.queue.length === 0) { this.holders = 1; return this.onceReleaser() }
    const pollMs = opts.pollMs ?? 0, timeoutMs = opts.timeoutMs
    let onAbort: (() => void) | null = null, timer: NodeJS.Timeout | null = null, pollTimer: NodeJS.Timeout | null = null

    return new Promise<() => void>((resolve, reject) => {
      let settled = false, entry: (() => void) | null = null, takenDirectly = false
      const cleanup = (): void => {
        if (onAbort) { signal?.removeEventListener('abort', onAbort); onAbort = null }
        if (timer) { clearTimeout(timer); timer = null }
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
      }
      const grant = (): void => { if (settled) return; settled = true; cleanup(); entry = null; resolve(this.onceReleaser()) }
      const fail = (err: unknown): void => {
        if (settled) return
        settled = true; cleanup()
        if (entry !== null) {
          const idx = this.queue.indexOf(entry)
          if (idx >= 0) this.queue.splice(idx, 1)
          else this.releaseOne()
          entry = null
        } else if (takenDirectly) this.releaseOne()
        reject(err)
      }
      entry = (): void => grant()
      this.queue.push(entry)
      onAbort = (): void => fail(new AbortedWaitError('aborted while waiting for the mutex'))
      signal?.addEventListener('abort', onAbort, { once: true })
      if (timeoutMs !== undefined && timeoutMs > 0) {
        timer = setTimeout(() => fail(new WaitTimeoutError('timed out waiting for the mutex')), timeoutMs)
        timer.unref?.()
      }
      if (pollMs > 0 && opts.shouldProceed !== undefined) {
        pollTimer = setInterval(() => {
          if (settled || this.holders >= 1 || this.queue[0] !== entry || !opts.shouldProceed?.()) return
          const idx = this.queue.indexOf(entry)
          if (idx >= 0) this.queue.splice(idx, 1)
          entry = null; takenDirectly = true; this.holders = 1; grant()
        }, pollMs)
        pollTimer.unref?.()
      }
    })
  }

  private onceReleaser(): () => void {
    let released = false
    return () => { if (!released) { released = true; this.releaseOne() } }
  }

  private releaseOne(): void {
    const next = this.queue.shift()
    if (next) queueMicrotask(next)
    else this.holders = Math.max(0, this.holders - 1)
  }
}

export const credentialSlotMutex = new AsyncMutex()
