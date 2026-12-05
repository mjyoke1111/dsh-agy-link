export const DEFAULT_JSON_BODY_MAX_BYTES = 1 * 1024 * 1024
export interface ReadJsonBodyOptions { maxBytes?: number }
export interface ReadJsonBodyResult { value: Record<string, unknown>; tooLarge: boolean; invalid: boolean }
interface BodyEmitter { on?(event: string, cb: (chunk?: Buffer) => void): void }

export function readJsonBody(req: unknown, opts: ReadJsonBodyOptions = {}): Promise<ReadJsonBodyResult> {
  const maxBytes = opts.maxBytes ?? DEFAULT_JSON_BODY_MAX_BYTES, emitter = req as BodyEmitter
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0, tooLarge = false, settled = false
    const done = (r: ReadJsonBodyResult): void => { if (settled) return; settled = true; resolve(r) }
    emitter.on?.('data', (chunk) => {
      if (settled) return
      const buf = chunk ?? Buffer.alloc(0)
      if ((size += buf.length) > maxBytes) { tooLarge = true; chunks.length = 0; return }
      chunks.push(buf)
    })
    emitter.on?.('end', () => {
      if (tooLarge) return done({ value: {}, tooLarge: true, invalid: false })
      try {
        const p: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        done(p !== null && typeof p === 'object' && !Array.isArray(p) ? { value: p as Record<string, unknown>, tooLarge: false, invalid: false } : { value: {}, tooLarge: false, invalid: true })
      } catch { done({ value: {}, tooLarge: false, invalid: true }) }
    })
    emitter.on?.('error', () => done({ value: {}, tooLarge: false, invalid: true }))
    emitter.on?.('aborted', () => done({ value: {}, tooLarge, invalid: true }))
    emitter.on?.('close', () => done({ value: {}, tooLarge, invalid: true }))
  })
}
