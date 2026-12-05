import type { HostServices } from '../../../host/services.ts'
import { longRouteTimeout } from '../../../common/timeouts.ts'
import { optStr, postJson, queryParam, sendJson, strField, type RawRes, type RouteRegistrar } from '../respond.ts'

const BAD_REQ_CODES = new Set(['TURN_NOT_FOUND', 'MESSAGE_NOT_FOUND', 'EMPTY_TEXT'])

function handleTranslate(services: HostServices, req: unknown, res: unknown): void {
  const { translation, getConfig } = services
  postJson(req, res, async (body, raw) => {
    const text = strField(body, 'text')
    const sessionId = strField(body, 'sessionId')
    const messageId = strField(body, 'messageId')
    const turn = typeof body.turn === 'number' && Number.isFinite(body.turn) ? body.turn : undefined
    const model = optStr(body, 'model')
    const effort = optStr(body, 'effort')
    const lang = optStr(body, 'lang')
    const base = { force: body.force === true, ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(lang ? { targetLanguage: lang } : {}) }
    const opts = { ...base, full: body.full === true, persist: body.persist !== false }
    try {
      const result = text.trim() !== ''
        ? await translation.translate({ text, ...base })
        : sessionId !== '' && messageId !== ''
          ? await translation.translateMessage(sessionId, messageId, opts)
          : sessionId !== '' && turn !== undefined
            ? await translation.translateTurn(sessionId, turn, opts)
            : sessionId !== ''
              ? await translation.translateLastTurn(sessionId, opts)
              : null
      if (result === null) { sendJson(raw, 400, { error: 'text, or sessionId (+ turn/messageId), is required' }); return }
      const status = result.ok ? 200 : result.code === 'TRANSIENT' ? 409 : BAD_REQ_CODES.has(result.code ?? '') ? 400 : 502
      sendJson(raw, status, result)
    } catch (e) { sendJson(raw, 500, { error: String(e) }) }
  }, { strict: true, timeoutMs: longRouteTimeout(getConfig().translateTimeoutMs) })
}

export function register(reg: RouteRegistrar, services: HostServices): void {
  const { translation } = services
  reg({ kind: 'exact', path: '/plugins/agy-link/translate', handler: (req, res) => handleTranslate(services, req, res) })
  reg({ kind: 'exact', path: '/plugins/agy-link/translate/pending', handler: (req, res) => {
    const session = queryParam(req, 'session')
    sendJson(res as RawRes, 200, { items: translation.pendingFor(session === '' ? undefined : session), stats: translation.stats() })
  } })
  reg({ kind: 'exact', path: '/plugins/agy-link/translate/turn', handler: (req, res) => {
    const session = queryParam(req, 'session')
    const turn = Number(queryParam(req, 'turn'))
    if (session === '' || !Number.isFinite(turn)) { sendJson(res as RawRes, 400, { error: 'session and turn are required' }); return }
    const ex = translation.existingTurn(session, turn)
    sendJson(res as RawRes, 200, ex === null ? { state: 'idle' } : { state: 'ready', seq: ex.seq, model: ex.model, effort: ex.effort })
  } })
  reg({ kind: 'exact', path: '/plugins/agy-link/translate/state', handler: (req, res) => {
    const session = queryParam(req, 'session')
    const message = queryParam(req, 'message')
    if (session === '' || message === '') { sendJson(res as RawRes, 400, { error: 'session and message are required' }); return }
    const ex = translation.existingMessage(session, message)
    sendJson(res as RawRes, 200, ex !== null
      ? { state: 'ready', seq: ex.seq, model: ex.model, effort: ex.effort }
      : { state: translation.isPending(session) ? 'busy' : 'idle' })
  } })
}
