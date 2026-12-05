import { Err, looksLikeTosViolation } from '../../common/types.ts'
import { buildTranslationRecord, cacheKey } from './records.ts'
import { buildTranslationPrompt, buildTranslationRequest, buildTranslationSetup, chunkText } from './prompt.ts'
import { allTextOfTurn, finalAnswerOfTurn, findTranslationRecord, isTurnRunning, lastCompletedTurn, sessionDigest, sessionEvents, turnOfMessage } from './session.ts'
import { resolveTranslateTarget } from './target.ts'
import { emptyResult, failureText, mapCode, sameModel } from './helpers.ts'
import {
  MAX_CACHE_ENTRIES, TRANSLATION_RECORD_TYPE,
  type PendingTranslation, type SessionEventLike, type TranslateRequest, type TranslateResult,
  type TranslateTarget, type TranslateTurnOptions, type TranslationRunnerRequest, type TranslationRunnerResult,
  type TranslationServiceDeps, type TurnAnswer,
} from './types.ts'

const RETRYABLE_CODES = new Set<string>([Err.RATE_LIMIT, Err.QUOTA, Err.NETWORK, Err.OVERLOADED, Err.ELIGIBILITY, Err.AUTH, Err.TIMEOUT, Err.PROCESS_EXIT, Err.EMPTY_RESPONSE])
const MAX_AUTO_SESSIONS = 500
const AUTO_RETRY_DELAYS_MS = [60_000, 120_000, 300_000, 600_000]
const AUTO_RETRYABLE = new Set<string>(['TIMEOUT', 'ABORTED', 'AGY_ERROR', 'NO_ACCOUNT'])

interface InflightTranslation { promise: Promise<TranslateResult>; ac: AbortController; waiters: number }

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => {
    const onAbort = () => { clearTimeout(timer); resolve() }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export class TranslationService {
  private readonly cache = new Map<string, TranslateResult>()
  private readonly inflight = new Map<string, InflightTranslation>()
  private readonly pending = new Map<string, PendingTranslation>()
  private readonly lastAutoAt = new Map<string, number>()
  private last: TranslateResult | null = null
  private count = 0
  private cacheHits = 0

  constructor(private readonly deps: TranslationServiceDeps) {}

  private schedule(fn: () => Promise<unknown>, ms: number): void {
    if (this.deps.schedule) return this.deps.schedule(fn, ms)
    const t = setTimeout(() => void fn().catch(() => undefined), ms)
    t.unref?.()
  }

  private now(): number { return this.deps.now?.() ?? Date.now() }
  target(override?: { model?: string; effort?: string }): TranslateTarget { return resolveTranslateTarget(this.deps.cfg(), this.deps.catalog(), override) }
  stats(): { count: number; cacheHits: number; last: TranslateResult | null } { return { count: this.count, cacheHits: this.cacheHits, last: this.last } }
  pendingFor(sessionId?: string): PendingTranslation[] {
    if (sessionId === undefined) return [...this.pending.values()]
    const one = this.pending.get(sessionId)
    return one ? [one] : []
  }
  isPending(sessionId: string): boolean { return this.pending.has(sessionId) }
  existingTurn(sessionId: string, turn: number, model?: string, effort?: string): { seq: number; text: string; model: string; effort: string } | null {
    return findTranslationRecord(sessionEvents(this.deps.getSession(sessionId)), turn, model, effort)
  }

  async translate(req: TranslateRequest, signal?: AbortSignal): Promise<TranslateResult> {
    const text = req.text ?? ''
    const target = this.target({ ...(req.model !== undefined ? { model: req.model } : {}), ...(req.effort !== undefined ? { effort: req.effort } : {}) })
    if (!text.trim()) return { ...emptyResult(target.model, target.effort), error: 'nothing to translate', code: 'EMPTY_TEXT' }
    if (signal?.aborted) return { ...emptyResult(target.model, target.effort), error: 'aborted', code: 'ABORTED' }
    const language = req.targetLanguage ?? this.deps.cfg().translateTargetLanguage
    const key = cacheKey(target.model, target.effort, language, text)
    if (req.force !== true) {
      const hit = this.cache.get(key)
      if (hit) { this.cacheHits++; return (this.last = { ...hit, cached: true }) }
      const running = this.inflight.get(key)
      if (running) return this.awaitInflight(running, target, signal)
    }
    const ac = new AbortController()
    const promise = this.runChunked(text, target, language, ac.signal, req.sessionId).finally(() => {
      if (this.inflight.get(key)?.promise === promise) this.inflight.delete(key)
    })
    const entry: InflightTranslation = { promise, ac, waiters: 0 }
    this.inflight.set(key, entry)
    return this.awaitInflight(entry, target, signal)
  }

  private awaitInflight(entry: InflightTranslation, target: TranslateTarget, signal?: AbortSignal): Promise<TranslateResult> {
    entry.waiters++
    if (!signal) return entry.promise.finally(() => { entry.waiters = Math.max(0, entry.waiters - 1) })
    return new Promise((resolve) => {
      let settled = false
      const settle = (res: TranslateResult) => { if (!settled) { settled = true; entry.waiters = Math.max(0, entry.waiters - 1); resolve(res) } }
      const onAbort = () => { settle({ ...emptyResult(target.model, target.effort), error: 'aborted', code: 'ABORTED' }); if (entry.waiters === 0) entry.ac.abort() }
      signal.addEventListener('abort', onAbort, { once: true })
      entry.promise.then(
        (res) => { signal.removeEventListener('abort', onAbort); settle(res) },
        (err) => { signal.removeEventListener('abort', onAbort); settle({ ...emptyResult(target.model, target.effort), error: err instanceof Error ? err.message : String(err), code: 'AGY_ERROR' }) },
      )
    })
  }

  private async runChunked(text: string, target: TranslateTarget, language: string, signal?: AbortSignal, sessionId?: string): Promise<TranslateResult> {
    const cfg = this.deps.cfg(), startedAt = this.now(), out: string[] = []
    let accountId: string | undefined
    const setupEvents = sessionId === undefined ? [] : sessionEvents(this.deps.getSession(sessionId))
    for (const chunk of chunkText(text, cfg.translateMaxChars)) {
      const res = await this.withRetry({
        prompt: buildTranslationPrompt(chunk, language, cfg.translateMaxChars, sessionId),
        text: buildTranslationRequest(chunk, language, cfg.translateMaxChars),
        setup: sessionId === undefined ? undefined : this.setupFor(sessionId, language, setupEvents),
        ...(sessionId !== undefined ? { sessionId } : {}),
        model: target.model, ...(target.effort ? { effort: target.effort } : {}),
        maxTokens: cfg.translateMaxTokens, timeoutMs: cfg.translateTimeoutMs,
        ...(signal !== undefined ? { signal } : {}),
      }, cfg.translateRetries, signal)
      if (!res.ok) {
        return (this.last = { ok: false, text: out.join('\n\n'), model: target.model, effort: target.effort, cached: false, durationMs: this.now() - startedAt, error: failureText(res.code, res.error), code: mapCode(res.code) })
      }
      if (res.accountId !== undefined) accountId = res.accountId
      out.push(res.text.trim())
    }
    const result: TranslateResult = { ok: true, text: out.join('\n\n'), model: target.model, effort: target.effort, cached: false, durationMs: this.now() - startedAt, ...(accountId !== undefined ? { accountId } : {}) }
    this.count++
    this.remember(cacheKey(target.model, target.effort, language, text), { ...result })
    return (this.last = result)
  }

  private remember(key: string, result: TranslateResult): void {
    this.cache.set(key, result)
    while (this.cache.size > MAX_CACHE_ENTRIES) { const k = this.cache.keys().next().value; if (k === undefined) break; this.cache.delete(k) }
  }

  private async withRetry(req: TranslationRunnerRequest, retries: number, signal?: AbortSignal): Promise<TranslationRunnerResult> {
    const maxNonQuota = Math.max(0, Math.round(retries))
    const maxQuota = Math.max(maxNonQuota, Math.min(Math.max(0, Math.round(this.deps.poolQuotaHops?.() ?? 0)), 16))
    let nonQuota = 0, quota = 0, attempt = 0
    let last: TranslationRunnerResult = { ok: false, text: '', error: 'translation was never attempted', code: Err.AGY_ERROR }
    for (;;) {
      if (signal?.aborted) return { ok: false, text: '', error: 'aborted', code: 'ABORTED' }
      try { last = await this.deps.run(req) } catch (e) { last = { ok: false, text: '', error: e instanceof Error ? e.message : String(e), code: Err.AGY_ERROR } }
      if (last.ok || last.code === 'ABORTED' || looksLikeTosViolation(last.error) || (last.code !== undefined && !RETRYABLE_CODES.has(last.code))) return last
      if (last.code === Err.RATE_LIMIT || last.code === Err.QUOTA) { if (++quota > maxQuota) return last }
      else if (++nonQuota > maxNonQuota) return last
      await delay((last.code === Err.EMPTY_RESPONSE ? 900 : 150) * ++attempt, signal)
    }
  }

  private setupFor(sessionId: string, language: string, events: readonly SessionEventLike[]): string {
    const cwd = this.deps.sessionCwd?.(sessionId), logPath = this.deps.sessionLogPath?.(sessionId), digest = sessionDigest(events, this.deps.cfg().translateMaxChars)
    return buildTranslationSetup({ sessionId, targetLanguage: language, ...(cwd ? { cwd } : {}), ...(logPath ? { logPath } : {}), ...(digest ? { digest } : {}) })
  }

  async translateTurn(sessionId: string, turn: number, opts: TranslateTurnOptions = {}, signal?: AbortSignal): Promise<TranslateResult> {
    const session = this.deps.getSession(sessionId), events = sessionEvents(session), target = this.target(opts)
    if (!session || !events.length) return { ...emptyResult(target.model, target.effort), error: 'session is not available', code: 'SESSION_UNAVAILABLE' }
    if (isTurnRunning(events, turn)) return { ...emptyResult(target.model, target.effort), error: 'the current turn is still running', code: 'TRANSIENT' }
    const answer = opts.full ? allTextOfTurn(events, turn) : finalAnswerOfTurn(events, turn)
    if (!answer?.text.trim()) return { ...emptyResult(target.model, target.effort), error: `no assistant text in turn ${turn}`, code: 'TURN_NOT_FOUND' }
    return this.translateAnswer(sessionId, turn, answer, opts, signal)
  }

  private async translateAnswer(sessionId: string, turn: number, answer: TurnAnswer, opts: TranslateTurnOptions, signal?: AbortSignal): Promise<TranslateResult> {
    const target = this.target(opts)
    if (opts.force !== true) {
      const ex = findTranslationRecord(sessionEvents(this.deps.getSession(sessionId)), turn, target.model, target.effort, answer.messageId)
      if (ex) return { ok: true, text: ex.text, model: ex.model || target.model, effort: ex.effort, cached: true, durationMs: 0, recordSeq: ex.seq, turn }
    }
    const res = await this.translate({
      text: answer.text, sessionId,
      ...(opts.model !== undefined ? { model: opts.model } : {}), ...(opts.effort !== undefined ? { effort: opts.effort } : {}),
      ...(opts.targetLanguage !== undefined ? { targetLanguage: opts.targetLanguage } : {}), ...(opts.force !== undefined ? { force: opts.force } : {}),
    }, signal)
    res.turn = turn
    if (res.ok && opts.persist !== false) res.recordSeq = await this.appendRecord(sessionId, turn, answer, res)
    return res
  }

  existingMessage(sessionId: string, messageId: string): { seq: number; text: string; model: string; effort: string } | null {
    const events = sessionEvents(this.deps.getSession(sessionId))
    for (const ev of events) {
      if (ev.type !== TRANSLATION_RECORD_TYPE) continue
      const d = ev.data !== null && typeof ev.data === 'object' ? (ev.data as Record<string, unknown>) : {}
      const text = typeof d.text === 'string' ? d.text : ''
      if (d.messageId === messageId && text.trim()) {
        return { seq: typeof ev.seq === 'number' && Number.isFinite(ev.seq) ? ev.seq : 0, text, model: typeof d.model === 'string' ? d.model : '', effort: typeof d.effort === 'string' ? d.effort : '' }
      }
    }
    const located = turnOfMessage(events, messageId)
    return located ? findTranslationRecord(events, located.turn, undefined, undefined, messageId) : null
  }

  async translateLastTurn(sessionId: string, opts: TranslateTurnOptions = {}, signal?: AbortSignal): Promise<TranslateResult> {
    const turn = lastCompletedTurn(sessionEvents(this.deps.getSession(sessionId)))
    if (turn === null) { const t = this.target(opts); return { ...emptyResult(t.model, t.effort), error: 'no completed turn in this session', code: 'TURN_NOT_FOUND' } }
    return this.translateTurn(sessionId, turn, opts, signal)
  }

  async translateMessage(sessionId: string, messageId: string, opts: TranslateTurnOptions = {}, signal?: AbortSignal): Promise<TranslateResult> {
    const events = sessionEvents(this.deps.getSession(sessionId)), target = this.target(opts)
    if (!events.length) return { ...emptyResult(target.model, target.effort), error: 'session is not available', code: 'SESSION_UNAVAILABLE' }
    const located = turnOfMessage(events, messageId)
    if (!located) {
      const last = lastCompletedTurn(events)
      return last !== null ? this.translateTurn(sessionId, last, { ...opts, full: false }, signal) : { ...emptyResult(target.model, target.effort), error: 'message not found in this session', code: 'MESSAGE_NOT_FOUND' }
    }
    const answer = located.text.trim() ? located : finalAnswerOfTurn(events, located.turn)
    if (!answer?.text.trim()) return { ...emptyResult(target.model, target.effort), error: 'that message carries no text to translate', code: 'MESSAGE_NOT_FOUND' }
    return this.translateAnswer(sessionId, located.turn, { text: answer.text, anchorSeq: located.anchorSeq || answer.anchorSeq, messageId, ...(answer.sourceModel ? { sourceModel: answer.sourceModel } : {}) }, { ...opts, full: false }, signal)
  }

  async autoTranslateTurn(sessionId: string, turn: number, attempt = 0): Promise<TranslateResult | null> {
    const cfg = this.deps.cfg()
    if (!(this.deps.autoEnabled?.(sessionId) ?? cfg.autoTranslate)) return null
    const answer = finalAnswerOfTurn(sessionEvents(this.deps.getSession(sessionId)), turn)
    if (!answer) return null
    const target = this.target()
    if (cfg.translateSkipSameModel && answer.sourceModel && sameModel(answer.sourceModel, target.model)) return null
    const now = this.now()
    if (attempt === 0) {
      const lastAt = this.lastAutoAt.get(sessionId)
      if (lastAt !== undefined && cfg.translateMinIntervalMs > 0 && now - lastAt < cfg.translateMinIntervalMs) return null
      this.lastAutoAt.delete(sessionId); this.lastAutoAt.set(sessionId, now)
      while (this.lastAutoAt.size > MAX_AUTO_SESSIONS) { const k = this.lastAutoAt.keys().next().value; if (k === undefined) break; this.lastAutoAt.delete(k) }
    }
    this.pending.set(sessionId, { turn, startedAt: now })
    try {
      const res = await this.translateTurn(sessionId, turn, { persist: true })
      const delayMs = AUTO_RETRY_DELAYS_MS[attempt]
      if (!res.ok && delayMs !== undefined && AUTO_RETRYABLE.has(res.code ?? '') && !looksLikeTosViolation(res.error)) {
        this.deps.log?.(`auto-translate of turn ${turn} failed (${res.code}); retry ${attempt + 1} in ${delayMs / 1000}s`)
        this.schedule(() => this.autoTranslateTurn(sessionId, turn, attempt + 1), delayMs)
      }
      return res
    } catch (e) {
      this.deps.log?.('auto-translate failed: ' + (e instanceof Error ? e.message : String(e)))
      return null
    } finally {
      this.pending.delete(sessionId)
    }
  }

  private async appendRecord(sessionId: string, turn: number, answer: TurnAnswer, res: TranslateResult): Promise<number | null> {
    if (!this.deps.appendRecord) return null
    try { return await this.deps.appendRecord(sessionId, buildTranslationRecord({ turn, answer, res, now: this.now() })) }
    catch (e) { this.deps.log?.('failed to persist translation record: ' + (e instanceof Error ? e.message : String(e))); return null }
  }
}
