export const DEFAULT_JSON_BODY_MAX_BYTES = 1 * 1024 * 1024
export interface ReadJsonBodyOptions { maxBytes?: number }
export interface ReadJsonBodyResult { value: Record<string, unknown>; tooLarge: boolean; invalid: boolean }
interface BodyEmitter {
  on?(event: string, cb: (chunk?: Buffer) => void): void
  off?(event: string, cb: (chunk?: Buffer) => void): void
  removeListener?(event: string, cb: (chunk?: Buffer) => void): void
}

export function readJsonBody(req: unknown, opts: ReadJsonBodyOptions = {}): Promise<ReadJsonBodyResult> {
  const maxBytes = opts.maxBytes ?? DEFAULT_JSON_BODY_MAX_BYTES, emitter = req as BodyEmitter
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0, tooLarge = false, settled = false
    const detach = (ev: string, cb: (chunk?: Buffer) => void): void => {
      if (typeof emitter.off === 'function') emitter.off(ev, cb)
      else emitter.removeListener?.(ev, cb)
    }
    const onData = (chunk?: Buffer): void => {
      if (settled) return
      const buf = chunk ?? Buffer.alloc(0)
      if ((size += buf.length) > maxBytes) { tooLarge = true; chunks.length = 0; return }
      chunks.push(buf)
    }
    const onEnd = (): void => {
      if (tooLarge) return done({ value: {}, tooLarge: true, invalid: false })
      try {
        const p: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        done(p !== null && typeof p === 'object' && !Array.isArray(p) ? { value: p as Record<string, unknown>, tooLarge: false, invalid: false } : { value: {}, tooLarge: false, invalid: true })
      } catch { done({ value: {}, tooLarge: false, invalid: true }) }
    }
    const onError = (): void => done({ value: {}, tooLarge: false, invalid: true })
    const onAbort = (): void => done({ value: {}, tooLarge, invalid: true })
    const done = (r: ReadJsonBodyResult): void => {
      if (settled) return; settled = true
      detach('data', onData); detach('end', onEnd); detach('error', onError); detach('aborted', onAbort); detach('close', onAbort)
      resolve(r)
    }
    emitter.on?.('data', onData); emitter.on?.('end', onEnd); emitter.on?.('error', onError)
    emitter.on?.('aborted', onAbort); emitter.on?.('close', onAbort)
  })
}
