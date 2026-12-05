import { spawn, type ChildProcess } from 'node:child_process'
import { tmpdir } from 'node:os'
import type { Readable, Writable } from 'node:stream'
import { modelFamilyOf, type ManagedAccount, type ModelFamily } from '../../common/pool-types.ts'
import {
  Err, isModelScopedQuotaFailure, isTransientBurstRateLimit, looksLikeAuthFailure, looksLikeAuthVerificationJitter,
  looksLikeEligibilityFailure, looksLikeHardRateLimit, looksLikeNetworkError, looksLikeRateLimit,
  looksLikeTosViolation, looksLikeValidationRequired, parseResetDurationMs, shouldMarkAuthRequired,
  type AgyEvent, type PluginConfig,
} from '../../common/types.ts'
import { resolveModelSlug } from '../../domain/models/parse.ts'
import { preemptAgyAutoUpdate } from '../../host/auto-updater.ts'
import { StreamJsonParser } from '../../host/parser.ts'
import type { AccountPoolManager } from '../../host/pool.ts'
import { parseEffortUnsupported, parseModelNotRecognized } from '../../provider/effort-policy.ts'
import { withAgyQuietEnv } from '../../runtime/agy/env.ts'
import { ensureIsolatedKeychain } from '../../runtime/agy/keychain.ts'
import { buildStreamInputLine, stripNulBytes } from '../../runtime/agy/process.ts'
import { buildAgyEnv } from '../../runtime/net/account-env.ts'
import type { TranslationRunnerRequest, TranslationRunnerResult } from './types.ts'

export const DEFAULT_IDLE_TTL_MS = 5 * 60_000
export const DEFAULT_MAX_TURNS = 8
export const DEFAULT_MAX_PROMPT_CHARS = 32_000
const STDERR_TAIL_CAP = 2048
const PRINT_TIMEOUT_ARG = '30m'

export interface WorkerProcessLike {
  readonly pid?: number; stdin: Writable | null; stdout: Readable | null; stderr: Readable | null
  on(event: 'close', listener: (code: number | null) => void): this
  on(event: 'error', listener: (err: Error) => void): this
  kill(signal?: NodeJS.Signals | number): boolean
}

export type WorkerSpawnFn = (command: string, args: readonly string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; stdio: ['pipe', 'pipe', 'pipe']; detached?: boolean; windowsHide?: boolean }) => WorkerProcessLike

export interface TranslationWorkerDeps {
  cfg: () => PluginConfig; bin: () => string | null; pool?: AccountPoolManager; log: (msg: string) => void
  isEffortUnsupported?: (model: string) => boolean
  rememberEffortUnsupported?: (model: string, errText: string) => void
  spawn?: WorkerSpawnFn; platform?: NodeJS.Platform; idleTtlMs?: number; maxTurns?: number; maxPromptChars?: number; now?: () => number
}

type TurnOutcome = { kind: 'result'; ok: boolean; response: string; error?: string } | { kind: 'timeout'; error: string } | { kind: 'aborted'; error: string } | { kind: 'exit'; code: number | null; error?: string }
interface TurnWaiter { deltaText: string; fullStepText: string; resolve: (outcome: TurnOutcome) => void }
interface ActiveWorker {
  key: string; account: ManagedAccount | undefined; model: string; effort: string; child: WorkerProcessLike
  parser: StreamJsonParser; stderrTail: string; turns: number; promptChars: number; lastUsedAt: number
  idleTimer: ReturnType<typeof setTimeout> | null; closed: boolean; activeTurn: TurnWaiter | null
}

function killWorkerProcess(w: ActiveWorker, platform: NodeJS.Platform): void {
  if (w.idleTimer) { clearTimeout(w.idleTimer); w.idleTimer = null }
  w.closed = true
  try { w.child.stdin?.end() } catch {}
  if (platform !== 'win32' && typeof w.child.pid === 'number' && w.child.pid > 0) {
    try { process.kill(-w.child.pid, 'SIGKILL'); return } catch {}
  }
  try { w.child.kill('SIGKILL') } catch {}
}

function attachWorkerStreams(w: ActiveWorker, onClose: (worker: ActiveWorker) => void): void {
  const dispatch = (events: AgyEvent[]) => {
    const waiter = w.activeTurn
    if (!waiter) return
    for (const ev of events) {
      if (ev.kind === 'step' && ev.stepKind === 'text') {
        if (ev.fragment) waiter.deltaText += ev.text
        else if (ev.text) waiter.fullStepText = ev.text
      } else if (ev.kind === 'result') {
        w.activeTurn = null
        waiter.resolve({ kind: 'result', ok: ev.ok, response: (ev.response || waiter.deltaText || waiter.fullStepText).trim(), ...(ev.error !== undefined ? { error: ev.error } : {}) })
        return
      }
    }
  }
  const failWaiter = (outcome: TurnOutcome) => { const waiter = w.activeTurn; if (waiter) { w.activeTurn = null; waiter.resolve(outcome) } }
  w.child.stdin?.on('error', () => undefined)
  w.child.stdout?.on('data', (buf: Buffer | string) => dispatch(w.parser.feed(typeof buf === 'string' ? buf : buf.toString('utf8'))))
  w.child.stderr?.on('data', (buf: Buffer | string) => { const next = w.stderrTail + (typeof buf === 'string' ? buf : buf.toString('utf8')); w.stderrTail = next.length > STDERR_TAIL_CAP ? next.slice(-STDERR_TAIL_CAP) : next })
  w.child.on('error', (err: Error) => { w.closed = true; onClose(w); failWaiter({ kind: 'exit', code: null, error: err.message }) })
  w.child.on('close', (code: number | null) => { w.closed = true; dispatch(w.parser.flush()); onClose(w); failWaiter({ kind: 'exit', code }) })
}

function awaitWorkerTurn(w: ActiveWorker, prompt: string, timeoutMs: number, signal: AbortSignal | undefined, onKill: () => void): Promise<TurnOutcome> {
  w.stderrTail = ''; w.parser.stats.lastResultError = undefined; w.parser.stats.sawAuthFailure = false; w.parser.stats.authFailureText = undefined
  return new Promise((resolve) => {
    let settled = false, timer: ReturnType<typeof setTimeout> | null = null
    const finish = (outcome: TurnOutcome) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      w.activeTurn = null
      resolve(outcome)
    }
    const onAbort = () => { onKill(); finish({ kind: 'aborted', error: 'aborted by caller' }) }
    w.activeTurn = { deltaText: '', fullStepText: '', resolve: finish }
    if (signal?.aborted) { onAbort(); return }
    signal?.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => { onKill(); finish({ kind: 'timeout', error: `translation timed out after ${timeoutMs}ms` }) }, Math.max(1_000, timeoutMs))
    timer.unref?.()
    try {
      if (!w.child.stdin) throw new Error('translation worker stdin unavailable')
      w.child.stdin.write(buildStreamInputLine(prompt), 'utf8')
    } catch (err) { onKill(); finish({ kind: 'exit', code: null, error: err instanceof Error ? err.message : String(err) }) }
  })
}

function waitForQueueOrAbort(queue: Promise<void>, signal: AbortSignal | undefined): Promise<boolean> {
  if (!signal) return queue.then(() => false)
  if (signal.aborted) return Promise.resolve(true)
  return new Promise((resolve) => {
    const onAbort = () => resolve(true)
    signal.addEventListener('abort', onAbort, { once: true })
    void queue.then(() => { signal.removeEventListener('abort', onAbort); resolve(signal.aborted) })
  })
}

export class TranslationWorkerPool {
  private worker: ActiveWorker | null = null
  private queue: Promise<void> = Promise.resolve()
  private disposed = false

  constructor(private readonly deps: TranslationWorkerDeps) {}

  private platform(): NodeJS.Platform { return this.deps.platform ?? process.platform }
  private now(): number { return this.deps.now?.() ?? Date.now() }

  async tryTranslate(req: TranslationRunnerRequest): Promise<TranslationRunnerResult | null> {
    if (this.disposed || this.platform() === 'win32' || (this.deps.spawn === undefined && process.env.NODE_TEST_CONTEXT !== undefined) || !this.deps.bin()) return null
    const startedAt = this.now()
    let releaseQueue!: () => void
    const prevQueue = this.queue, gate = new Promise<void>((r) => { releaseQueue = r })
    this.queue = prevQueue.then(() => gate, () => gate)
    const aborted = await waitForQueueOrAbort(prevQueue, req.signal)
    if (aborted || this.disposed) {
      releaseQueue()
      return this.disposed ? null : { ok: false, text: '', code: 'ABORTED', error: 'aborted by caller', durationMs: this.now() - startedAt }
    }
    try { return await this.execute(req, startedAt) } finally { releaseQueue() }
  }

  dispose(): void { this.disposed = true; this.dropWorker(this.worker) }

  private dropWorker(target: ActiveWorker | null): void {
    if (!target) return
    if (this.worker === target) this.worker = null
    killWorkerProcess(target, this.platform())
  }

  private armIdleTimer(target: ActiveWorker): void {
    if (target.idleTimer) clearTimeout(target.idleTimer)
    target.idleTimer = setTimeout(() => { if (this.worker === target && !target.activeTurn) this.dropWorker(target) }, this.deps.idleTtlMs ?? DEFAULT_IDLE_TTL_MS)
    target.idleTimer.unref?.()
  }

  private ensureWorker(bin: string, cfg: PluginConfig, account: ManagedAccount | undefined, model: string, effort: string, promptLen: number, sessionScope: string): ActiveWorker {
    const key = `${account?.id ?? 'default'}|${sessionScope}|${model}|${effort}`
    const maxTurns = this.deps.maxTurns ?? DEFAULT_MAX_TURNS, maxChars = this.deps.maxPromptChars ?? DEFAULT_MAX_PROMPT_CHARS, idleTtlMs = this.deps.idleTtlMs ?? DEFAULT_IDLE_TTL_MS
    const cur = this.worker
    if (cur && !cur.closed) {
      if (cur.key === key && this.now() - cur.lastUsedAt <= idleTtlMs && cur.turns < maxTurns && cur.promptChars + promptLen <= maxChars) {
        if (cur.idleTimer) { clearTimeout(cur.idleTimer); cur.idleTimer = null }
        return cur
      }
      this.dropWorker(cur)
    }
    if (account?.dir && !account.systemHome) { try { ensureIsolatedKeychain(account.dir) } catch {} }
    const env = withAgyQuietEnv(buildAgyEnv({ account, cfg, telemetryFlags: cfg.disableTelemetry }))
    if (cfg.suppressAgyAutoUpdate !== false) preemptAgyAutoUpdate(env, this.now())
    const args = ['-p=', '--output-format', 'stream-json', '--input-format', 'stream-json', '--mode', 'plan', '--model', model, '--print-timeout', PRINT_TIMEOUT_ARG, ...(effort ? ['--effort', effort] : [])]
    const spawnFn: WorkerSpawnFn = this.deps.spawn ?? ((cmd, a, opts) => spawn(cmd, a, opts) as ChildProcess)
    const child = spawnFn(bin, args, { cwd: tmpdir(), env, stdio: ['pipe', 'pipe', 'pipe'], detached: this.platform() !== 'win32', windowsHide: true })
    const created: ActiveWorker = { key, account, model, effort, child, parser: new StreamJsonParser(), stderrTail: '', turns: 0, promptChars: 0, lastUsedAt: this.now(), idleTimer: null, closed: false, activeTurn: null }
    attachWorkerStreams(created, (w) => { if (this.worker === w) this.worker = null })
    return (this.worker = created)
  }

  private async execute(req: TranslationRunnerRequest, startedAt: number): Promise<TranslationRunnerResult | null> {
    if (req.signal?.aborted) return { ok: false, text: '', code: 'ABORTED', error: 'aborted by caller', durationMs: this.now() - startedAt }
    const bin = this.deps.bin()
    if (!bin) return null
    const cfg = this.deps.cfg(), resolvedModel = resolveModelSlug(req.model), family: ModelFamily = modelFamilyOf(resolvedModel), pool = this.deps.pool
    let account: ManagedAccount | undefined
    if (pool) {
      const selected = pool.selectAccount(family, resolvedModel)
      if (!selected && pool.getAccounts().length > 0) return { ok: false, text: '', code: Err.QUOTA, error: 'no eligible Antigravity account available', durationMs: this.now() - startedAt }
      account = selected ?? undefined
    }
    const prompt = stripNulBytes(req.prompt), sessionScope = req.sessionId?.trim() || 'anon'
    for (let attempt = 0; attempt < 2; attempt++) {
      const wanted = attempt === 0 ? (req.effort ?? '').trim() : ''
      const effort = wanted && !this.deps.isEffortUnsupported?.(resolvedModel) ? wanted : ''
      const active = this.ensureWorker(bin, cfg, account, resolvedModel, effort, prompt.length, sessionScope)
      const outcome = await awaitWorkerTurn(active, prompt, req.timeoutMs, req.signal, () => this.dropWorker(active))
      const res = this.handleOutcome(active, outcome, prompt.length, family, resolvedModel, account, effort, attempt === 0, startedAt)
      if (res !== 'retry-without-effort') return res
    }
    return { ok: false, text: '', code: Err.AGY_ERROR, error: 'translation failed after effort retry', durationMs: this.now() - startedAt }
  }

  private handleOutcome(active: ActiveWorker, outcome: TurnOutcome, promptLen: number, family: ModelFamily, resolvedModel: string, account: ManagedAccount | undefined, effort: string, canRetryEffort: boolean, startedAt: number): TranslationRunnerResult | 'retry-without-effort' {
    const durationMs = this.now() - startedAt, pool = this.deps.pool, sawAuth = active.parser.stats.sawAuthFailure
    if (outcome.kind === 'result' && outcome.ok) {
      if (looksLikeTosViolation(outcome.response)) { this.dropWorker(active); return this.mapFailure(outcome.response, pool, account, family, resolvedModel, true, durationMs, sawAuth) }
      if (!outcome.response) {
        this.finishHealthyTurn(active, promptLen)
        this.deps.log(`translation worker produced empty response: model=${resolvedModel} durationMs=${durationMs}`)
        return { ok: false, text: '', code: Err.EMPTY_RESPONSE, error: 'the translate model returned no text', ...(account ? { accountId: account.id } : {}), durationMs }
      }
      if (account) pool?.recordSuccess(account.id, family)
      this.finishHealthyTurn(active, promptLen)
      return { ok: true, text: outcome.response, ...(account ? { accountId: account.id } : {}), durationMs }
    }
    const errText = [...(outcome.kind === 'result' ? [outcome.error, outcome.response] : [outcome.error]), active.parser.stats.lastResultError, active.parser.stats.authFailureText, active.stderrTail]
      .filter((s): s is string => typeof s === 'string' && s.trim() !== '').join('\n')
    const refused = parseEffortUnsupported(errText)
    if (canRetryEffort && effort && (refused !== null || (/--effort/i.test(errText) && /not supported|unsupported/i.test(errText)))) {
      this.deps.rememberEffortUnsupported?.(refused ?? resolvedModel, errText)
      this.dropWorker(active)
      return 'retry-without-effort'
    }
    this.dropWorker(active)
    if (outcome.kind === 'aborted') return { ok: false, text: '', code: 'ABORTED', error: outcome.error, durationMs }
    if (outcome.kind === 'timeout') return { ok: false, text: '', code: Err.TIMEOUT, error: outcome.error, durationMs }
    return this.mapFailure(errText, pool, account, family, resolvedModel, outcome.kind === 'result', durationMs, sawAuth)
  }

  private finishHealthyTurn(active: ActiveWorker, promptLen: number): void {
    active.turns += 1; active.promptChars += promptLen; active.lastUsedAt = this.now()
    if (active.turns >= (this.deps.maxTurns ?? DEFAULT_MAX_TURNS) || active.promptChars >= (this.deps.maxPromptChars ?? DEFAULT_MAX_PROMPT_CHARS)) this.dropWorker(active)
    else if (!active.closed) this.armIdleTimer(active)
  }

  private mapFailure(errText: string, pool: AccountPoolManager | undefined, account: ManagedAccount | undefined, family: ModelFamily, resolvedModel: string, wasResult: boolean, durationMs: number, sawAuth: boolean): TranslationRunnerResult {
    const fail = (code: string, error = errText) => ({ ok: false, text: '', code, error, ...(account ? { accountId: account.id } : {}), durationMs })
    if (looksLikeTosViolation(errText)) { if (account) pool?.markAuthRequired(account.id, errText); return fail(Err.AGY_ERROR) }
    if (looksLikeValidationRequired(errText)) return fail(Err.AGY_ERROR)
    if (looksLikeHardRateLimit(errText) && !isTransientBurstRateLimit(errText)) {
      if (account && pool) {
        const resetMs = parseResetDurationMs(errText)
        if (isModelScopedQuotaFailure(errText)) pool.advanceAccount(account.id, family, resolvedModel)
        else pool.recordFailure(account.id, family, errText, resetMs ? new Date(this.now() + resetMs).toISOString() : undefined)
        if (pool.getActiveAccountId(family) === account.id) pool.advanceAccount(account.id, family, resolvedModel)
      }
      return fail(Err.RATE_LIMIT)
    }
    if (looksLikeRateLimit(errText)) return fail(Err.OVERLOADED)
    if (looksLikeNetworkError(errText) || looksLikeAuthVerificationJitter(errText)) return fail(Err.NETWORK)
    const unrecog = parseModelNotRecognized(errText)
    if (unrecog || looksLikeEligibilityFailure(errText)) {
      if (account && pool) {
        if (unrecog) (pool as unknown as { markModelUnsupported?: (id: string, m: string) => void }).markModelUnsupported?.(account.id, unrecog)
        pool.advanceAccount(account.id, family, resolvedModel)
      }
      return fail(Err.ELIGIBILITY)
    }
    if (sawAuth || looksLikeAuthFailure(errText)) {
      if (account && pool && shouldMarkAuthRequired(Err.AUTH, errText)) {
        pool.noteAuthFailure(account.id, errText)
        if (pool.getActiveAccountId(family) === account.id) pool.advanceAccount(account.id, family, resolvedModel)
      }
      return fail(Err.AUTH)
    }
    return fail(wasResult ? Err.AGY_ERROR : Err.PROCESS_EXIT, errText || 'translation worker failed')
  }
}
