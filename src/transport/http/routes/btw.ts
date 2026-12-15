import type { HostServices } from '../../../host/services.ts'
import { optStr, postJson, queryParam, requireMethod, sendJson, strField, type RawRes, type RouteRegistrar } from '../respond.ts'

type SseRes = RawRes & { write?: (chunk: string) => boolean }
type Closeable = { on?: (event: string, cb: () => void) => unknown; off?: (event: string, cb: () => void) => unknown; removeListener?: (event: string, cb: () => void) => unknown }

function requireGetSession(req: unknown, res: unknown): string | null {
  if (requireMethod(req, res, 'GET', true)) return null
  const session = queryParam(req, 'session').trim()
  if (session === '') { sendJson(res as RawRes, 400, { ok: false, error: 'session query parameter is required' }); return null }
  return session
}

function handleStream(services: HostServices, req: unknown, res: unknown, activeStreams: Set<() => void>): void {
  const session = requireGetSession(req, res)
  if (session === null) return
  const raw = res as SseRes
  if (typeof raw.write !== 'function') { sendJson(raw, 200, { ok: true, state: services.btw.view(session) }); return }
  try {
    raw.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' })
  } catch { return }

  let closed = false
  let unsub: (() => void) | null = null
  let unsubDispose: (() => void) | null = null
  let keepalive: ReturnType<typeof setInterval> | null = null
  let endStream: () => void = () => {}
  const cleanup = (): void => {
    if (closed) return
    closed = true
    activeStreams.delete(endStream)
    if (keepalive !== null) { clearInterval(keepalive); keepalive = null }
    unsub?.(); unsub = null
    unsubDispose?.(); unsubDispose = null
    const detach = (target: Closeable) => { if (typeof target?.off === 'function') target.off('close', cleanup); else target?.removeListener?.('close', cleanup) }
    detach(req as Closeable); detach(res as Closeable)
  }
  endStream = () => { cleanup(); try { raw.end?.() } catch {} }
  const sendState = (state: unknown): void => {
    if (closed) return
    try { raw.write?.(`event: state\ndata: ${JSON.stringify(state)}\n\n`) } catch { cleanup() }
  }

  activeStreams.add(endStream)
  unsubDispose = services.btw.onDispose?.(endStream) ?? null
  if (closed) return
  unsub = services.btw.subscribe(session, sendState)
  sendState(services.btw.view(session))
  if (closed) return

  keepalive = setInterval(() => { if (!closed) try { raw.write?.(': keepalive\n\n') } catch { cleanup() } }, 20_000)
  keepalive.unref?.()
  ;(req as Closeable)?.on?.('close', cleanup)
  ;(res as Closeable)?.on?.('close', cleanup)
}

function btwPost(
  req: unknown,
  res: unknown,
  fn: (sessionId: string, body: Record<string, unknown>, raw: RawRes) => void,
  requireQuestion = false,
): void {
  postJson(req, res, (body, raw) => {
    const sessionId = strField(body, 'sessionId', true)
    const question = requireQuestion ? strField(body, 'question', true) : 'ok'
    if (sessionId === '' || question === '') {
      sendJson(raw, 400, { ok: false, error: requireQuestion ? 'sessionId and question are required' : 'sessionId is required' })
      return
    }
    fn(sessionId, body, raw)
  }, { strict: true, strictOk: true })
}

export function register(reg: RouteRegistrar, services: HostServices): () => void {
  const activeStreams = new Set<() => void>()
  reg({ kind: 'exact', path: '/plugins/agy-link/btw/state', handler: (req, res) => {
    const session = requireGetSession(req, res)
    if (session !== null) sendJson(res as RawRes, 200, { ok: true, state: services.btw.view(session) })
  } })
  reg({ kind: 'exact', path: '/plugins/agy-link/btw/stream', handler: (req, res) => handleStream(services, req, res, activeStreams) })
  reg({ kind: 'exact', path: '/plugins/agy-link/btw/ask', handler: (req, res) => btwPost(req, res, (sessionId, body, raw) => {
    const model = optStr(body, 'model')
    const effort = optStr(body, 'effort')
    const started = services.btw.start({
      sessionId, question: strField(body, 'question', true), followUp: body.followUp === true, newThread: body.newThread === true,
      ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}),
    })
    sendJson(raw, 200, { ok: true, entryId: started.entryId, state: started.view })
  }, true) })
  reg({ kind: 'exact', path: '/plugins/agy-link/btw/cancel', handler: (req, res) => btwPost(req, res, (sessionId, _b, raw) => {
    const cancelled = services.btw.cancel(sessionId)
    sendJson(raw, 200, { ok: true, cancelled, state: services.btw.view(sessionId) })
  }) })
  reg({ kind: 'exact', path: '/plugins/agy-link/btw/dismiss', handler: (req, res) => btwPost(req, res, (sessionId, body, raw) => {
    const open = typeof body.open === 'boolean' ? body.open : services.btw.view(sessionId).open
    const activeIndex = typeof body.activeIndex === 'number' ? body.activeIndex : undefined
    sendJson(raw, 200, { ok: true, state: services.btw.dismiss(sessionId, open, activeIndex) })
  }) })
  reg({ kind: 'exact', path: '/plugins/agy-link/btw/clear', handler: (req, res) => btwPost(req, res, (sessionId, _b, raw) => {
    sendJson(raw, 200, { ok: true, state: services.btw.clear(sessionId) })
  }) })
  return () => { for (const end of [...activeStreams]) end(); activeStreams.clear() }
}
