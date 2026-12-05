import { createHash } from 'node:crypto'
import { readJsonBody } from '../../host/read-json-body.ts'
import { ROUTE_TIMEOUT_MS } from '../../common/timeouts.ts'

export { ROUTE_TIMEOUT_MS }

export type StatusWriter = { writeHead(status: number, headers: Record<string, string>): unknown; end(body?: unknown): unknown }
export type RawReq = { method?: string; on(event: string, cb: (chunk: Buffer) => void): unknown }
export type RawRes = StatusWriter
export type WebServerLike = { port?: number; register(route: Route): unknown }
export type RouteHandler = (req: unknown, res: unknown) => void
export type Route = { kind: string; path: string; handler: RouteHandler }
export type RouteRegistrar = (route: Route) => void

const answered = new WeakSet<object>()
const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' }
const stripWeak = (tag: string): string => tag.trim().replace(/^W\//i, '')

export const sendJson = (res: RawRes, status: number, body: unknown): void => {
  if (answered.has(res as object)) return
  answered.add(res as object)
  try { res.writeHead(status, JSON_HEADERS); res.end(JSON.stringify(body)) } catch {}
}

export const headerOf = (req: unknown, name: string): string => {
  const headers = (req as { headers?: Record<string, unknown> } | null)?.headers
  if (!headers || typeof headers !== 'object') return ''
  const raw = headers[name.toLowerCase()] ?? headers[name]
  return typeof raw === 'string' ? raw : Array.isArray(raw) && typeof raw[0] === 'string' ? raw[0] : ''
}

export const sendJsonWithEtag = (req: unknown, res: RawRes, status: number, body: unknown): void => {
  if (answered.has(res as object)) return
  answered.add(res as object)
  try {
    const payload = JSON.stringify(body)
    const etag = `W/"${createHash('sha1').update(payload).digest('base64url').slice(0, 16)}"`
    const inm = headerOf(req, 'if-none-match')
    const matched = inm !== '' && inm.split(',').some((t) => stripWeak(t) === stripWeak(etag) || t.trim() === '*')
    if (matched && status === 200) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' }); res.end(); return
    }
    res.writeHead(status, { ...JSON_HEADERS, ETag: etag, 'Cache-Control': 'no-cache' })
    res.end(payload)
  } catch {}
}

export function runRoute(res: unknown, body: () => Promise<void>, timeoutMs: number = ROUTE_TIMEOUT_MS): void {
  const raw = res as RawRes
  const timer = setTimeout(() => sendJson(raw, 504, { ok: false, error: 'request timed out' }), timeoutMs)
  timer.unref?.()
  void body()
    .catch((err: unknown) => sendJson(raw, 500, { ok: false, error: err instanceof Error ? err.message : String(err) }))
    .finally(() => clearTimeout(timer))
}

export const readBody = async (req: unknown, strict = false): Promise<Record<string, unknown>> => {
  const result = await readJsonBody(req)
  return result.invalid || result.tooLarge ? (strict ? { __invalidJson: true } : {}) : result.value
}

export const methodOf = (req: unknown): string => {
  const m = (req as { method?: unknown }).method
  return typeof m === 'string' ? m.toUpperCase() : 'GET'
}

export const queryParam = (req: unknown, key: string): string => {
  const rawUrl = (req as { url?: unknown }).url
  if (typeof rawUrl !== 'string') return ''
  const qIdx = rawUrl.indexOf('?')
  if (qIdx < 0) return ''
  const prefix = key + '='
  let pos = qIdx + 1
  while (pos <= rawUrl.length) {
    const amp = rawUrl.indexOf('&', pos)
    const end = amp < 0 ? rawUrl.length : amp
    if (rawUrl.startsWith(prefix, pos) && end > pos + prefix.length) {
      const raw = rawUrl.slice(pos + prefix.length, end)
      try { return decodeURIComponent(raw) } catch { return raw }
    }
    if (amp < 0) break
    pos = amp + 1
  }
  return ''
}

export const requireMethod = (req: unknown, res: unknown, method: 'GET' | 'POST', withOk = false): boolean => {
  if (methodOf(req) === method) return false
  sendJson(res as RawRes, 405, withOk ? { ok: false, error: `${method} only` } : { error: `${method} only` })
  return true
}

export const postJson = (
  req: unknown,
  res: unknown,
  fn: (body: Record<string, unknown>, raw: RawRes) => Promise<void> | void,
  opts?: { strict?: boolean; strictOk?: boolean; timeoutMs?: number },
): void => {
  runRoute(res, async () => {
    if (requireMethod(req, res, 'POST')) return
    const body = await readBody(req, opts?.strict)
    if (opts?.strict && body.__invalidJson === true) {
      sendJson(res as RawRes, 400, opts.strictOk ? { ok: false, error: 'invalid JSON body' } : { error: 'invalid JSON body' })
      return
    }
    await fn(body, res as RawRes)
  }, opts?.timeoutMs)
}

export const strField = (body: Record<string, unknown>, key: string, trim = false): string =>
  typeof body[key] === 'string' ? (trim ? body[key].trim() : body[key]) : ''

export const optStr = (body: Record<string, unknown>, key: string): string | undefined => {
  const v = typeof body[key] === 'string' ? body[key].trim() : ''
  return v !== '' ? v : undefined
}
