import type { Context } from '@deepseek-ai/cordis'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { Err, PROVIDER_ID, type PluginConfig } from '../common/types.ts'
import type { MediaRefLike } from './media.ts'
import type { TranslationRunnerRequest, TranslationRunnerResult } from '../features/translation/types.ts'
import type { TranslationWorkerPool } from '../features/translation/worker.ts'
import { BtwService, type BtwContextSnapshot, type BtwOneShotRequest, type BtwOneShotResult } from '../features/btw/service.ts'
import { extractLiveRunProgress, extractRecentHistory, type SessionLike } from './commands/slash-context.ts'
import { runAgyOnce } from './oneshot.ts'
import type { AccountPoolManager } from './pool.ts'
import type { ModelCatalog } from './models.ts'
import type { CommandDeps } from './commands/shared.ts'

type SessionEvents = { log?: readonly { type: string; data?: unknown }[]; snapshotEvents?(): readonly { type: string; data?: unknown }[]; ownEvents?(): readonly { type: string; data?: unknown }[]; events?: readonly { type: string; data?: unknown }[] }
const ctxSvc = <T>(ctx: Context, key: string): T | undefined => (ctx.get(key as never) as T | undefined) ?? ((ctx as unknown as Record<string, unknown>)[key] as T | undefined)
const readEvs = (s: SessionEvents | undefined) => s?.snapshotEvents?.() ?? s?.ownEvents?.() ?? s?.log ?? s?.events

export class Semaphore {
  private active = 0
  private queue: Array<() => void> = []
  constructor(private readonly max: () => number) {}
  private makeReleaser(): () => void {
    let done = false
    return () => { if (done) return; done = true; if (this.active > 0) this.active--; this.queue.shift()?.() }
  }
  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw new Error('aborted before semaphore acquisition')
    const limit = this.max()
    if (limit <= 0 || this.active < limit) { this.active++; return this.makeReleaser() }
    return new Promise((resolve, reject) => {
      const entry = () => { signal?.removeEventListener('abort', onAbort); this.active++; resolve(this.makeReleaser()) }
      const onAbort = () => { const i = this.queue.indexOf(entry); if (i >= 0) this.queue.splice(i, 1); reject(new Error('aborted while waiting for semaphore slot')) }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.queue.push(entry)
    })
  }
}

export function findSessionLogFile(dshHomeDir: string, sessionId: string): string | undefined {
  if (!sessionId) return undefined
  try {
    const root = join(dshHomeDir, 'sessions')
    for (const bucket of readdirSync(root)) {
      const dir = join(root, bucket, 'session-' + sessionId)
      let names: string[]
      try { names = readdirSync(dir) } catch { continue }
      for (const name of names) if (name.startsWith('session.') && name.endsWith('.jsonl.zstd')) return join(dir, name)
    }
  } catch {}
  return undefined
}

export function resolveSessionGoal(ctx: Context, sessionId: string): { goalId: string; revision: number } | null | undefined {
  try {
    const agent = ctxSvc<{ get(id: unknown): unknown }>(ctx, 'agents')?.get(sessionId)
    const goals = ctxSvc<{ get(agent: unknown): { id?: string; revision?: number; phase?: string; activation?: string } | undefined }>(ctx, 'goals')
    if (agent && goals) {
      const g = goals.get(agent)
      return g?.id && g.phase === 'active' && (g.activation === undefined || g.activation === 'armed') ? { goalId: g.id, revision: typeof g.revision === 'number' ? g.revision : 1 } : null
    }
  } catch {}
  const evs = readEvs(ctxSvc<{ get(id: unknown): SessionEvents | undefined }>(ctx, 'sessions')?.get(sessionId))
  if (!evs) return undefined
  for (let i = evs.length - 1; i >= 0; i--) {
    const ev = evs[i]
    if (ev?.type !== 'goal/change' || !ev.data || typeof ev.data !== 'object') continue
    const d = ev.data as { operation?: string; goal?: { id?: string; revision?: number; phase?: string } }
    if (d.operation === 'clear') return null
    return d.goal?.id && d.goal.phase === 'active' ? { goalId: d.goal.id, revision: typeof d.goal.revision === 'number' ? d.goal.revision : 1 } : null
  }
  return null
}

export function resolveSessionPlanMode(ctx: Context, sessionId: string): boolean | undefined {
  if (!sessionId) return undefined
  try {
    const agent = ctxSvc<{ get(id: unknown): unknown }>(ctx, 'agents')?.get(sessionId)
    const pm = ctxSvc<{ get(agent: unknown): { active?: boolean; pending?: boolean } | undefined }>(ctx, 'planMode')
    if (!agent || typeof pm?.get !== 'function') return undefined
    const st = pm.get(agent)
    if (!st || typeof st !== 'object') return undefined
    return typeof st.pending === 'boolean' ? st.pending : typeof st.active === 'boolean' ? st.active : undefined
  } catch { return undefined }
}

export function latestAgyModelOf(session: unknown): string | undefined {
  try {
    const evs = readEvs(session as SessionEvents | undefined)
    if (!evs) return undefined
    for (let i = evs.length - 1; i >= 0; i--) {
      const ev = evs[i]
      if (ev?.type !== 'model/selection' || !ev.data || typeof ev.data !== 'object') continue
      const d = ev.data as { provider?: unknown; model?: unknown }
      if (d.provider !== PROVIDER_ID) return undefined
      return typeof d.model === 'string' && d.model.trim() ? d.model.trim() : undefined
    }
  } catch {}
  return undefined
}

export function resolveSessionPendingModel(ctx: Context, sessionId: string): string | undefined {
  if (!sessionId) return undefined
  try { return latestAgyModelOf(ctxSvc<{ get(id: unknown): SessionEvents | undefined }>(ctx, 'sessions')?.get(sessionId)) } catch { return undefined }
}

export function syncSessionModelSelection(ctx: Context, sessionId: string, model: string, effort?: string): void {
  if (!sessionId) return
  const selection = { provider: PROVIDER_ID, model, ...(effort ? { reasoningEffort: effort } : {}) }
  try {
    const s = ctxSvc<{ get(id: unknown): { append?: (t: string, d: unknown) => unknown } }>(ctx, 'sessions')?.get(sessionId)
    if (typeof s?.append === 'function') s.append('model/selection', selection)
  } catch {}
  try {
    type AgentHandle = { model?: { select?: (sel: unknown) => unknown } }
    type AgentsSvc = { get?: (id: unknown) => AgentHandle | undefined; resolve?: (id: unknown) => Promise<AgentHandle | undefined> | AgentHandle | undefined; selectForNextRequest?: (a: unknown, s: unknown) => void }
    const agents = ctxSvc<AgentsSvc>(ctx, 'agents')
    if (!agents) return
    const apply = (a: AgentHandle | undefined): void => {
      if (!a) return
      if (typeof a.model?.select === 'function') a.model.select(selection)
      else if (typeof agents.selectForNextRequest === 'function') agents.selectForNextRequest(a, selection)
    }
    if (typeof agents.resolve === 'function') void Promise.resolve(agents.resolve(sessionId)).then(apply).catch(() => undefined)
    else if (typeof agents.get === 'function') apply(agents.get(sessionId))
  } catch {}
}

export async function readSessionImage(ctx: Context, dshHomeDir: string, ref: MediaRefLike): Promise<Uint8Array | null> {
  type AttachmentsSvc = { readImage?: (r: MediaRefLike) => Promise<{ data?: Uint8Array } | null>; readAttachment?: (r: MediaRefLike) => Promise<{ data?: Uint8Array } | Uint8Array | null>; read?: (idOrRef: unknown) => Promise<{ data?: Uint8Array } | Uint8Array | null> }
  const svc = ctxSvc<AttachmentsSvc>(ctx, 'attachments')
  if (svc) {
    for (const fn of [svc.readImage, svc.readAttachment, svc.read]) {
      if (typeof fn !== 'function') continue
      try {
        const stored = await fn.call(svc, ref)
        if (stored instanceof Uint8Array) return stored
        if (stored && typeof stored === 'object' && stored.data) return stored.data
      } catch {}
    }
  }
  if (typeof ref.attachmentId === 'string' && ref.attachmentId) {
    try { return readFileSync(join(dshHomeDir, 'attachments', 'v1', 'objects', ref.attachmentId.slice(0, 2), ref.attachmentId)) } catch {}
  }
  if (typeof ref.path === 'string' && ref.path) {
    try { return readFileSync(ref.path) } catch {}
  }
  return null
}

export async function runTranslationStream(ctx: Context, getConfig: () => PluginConfig, log: (msg: string) => void, req: TranslationRunnerRequest, workerPool?: TranslationWorkerPool): Promise<TranslationRunnerResult> {
  if (workerPool !== undefined) { const fast = await workerPool.tryTranslate(req); if (fast !== null) return fast }
  const startedAt = Date.now(), controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`translation timed out after ${req.timeoutMs}ms`)), Math.max(1_000, req.timeoutMs))
  timer.unref?.()
  const signal = req.signal === undefined ? controller.signal : AbortSignal.any([req.signal, controller.signal])
  try {
    const options = {
      provider: PROVIDER_ID, model: req.model, ...(req.sessionId === undefined ? {} : { sessionId: req.sessionId }),
      messages: [createUserMessage({ content: [{ type: 'text', text: req.prompt }], source: { kind: 'user' } })],
      maxTokens: req.maxTokens, ...(req.effort ? { reasoningEffort: req.effort } : {}), purpose: 'translation', signal,
      ...(getConfig().translateBindConversation && req.setup !== undefined ? { agyTranslateSession: { setup: req.setup, text: req.text ?? req.prompt } } : {}),
    } as unknown as GenerateOptions
    let text = '', failure: { code?: string; message?: string } | null = null, finishKind: string | undefined
    for await (const chunk of ctx.llm.stream(options) as AsyncIterable<StreamChunk>) {
      if (chunk.type === 'text-delta') text += chunk.text
      else if (chunk.type === 'finish') {
        finishKind = chunk.reason.kind
        if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') {
          const f = (chunk.reason as { failure?: { code?: string; message?: string } }).failure
          failure = { ...(f?.code === undefined ? {} : { code: f.code }), ...(f?.message === undefined ? {} : { message: f.message }) }
        }
      }
    }
    const durationMs = Date.now() - startedAt
    if (failure !== null) return { ok: false, text: text.trim(), durationMs, ...(failure.code === undefined ? {} : { code: failure.code }), ...(failure.message === undefined ? {} : { error: failure.message }) }
    const trimmed = text.trim()
    if (!trimmed) {
      const detail = finishKind === undefined ? '' : ` (finish: ${finishKind})`
      log(`translation produced no text: model=${req.model} effort=${req.effort || '-'} durationMs=${durationMs}${detail}`)
      return { ok: false, text: '', durationMs, code: Err.EMPTY_RESPONSE, error: 'the translate model returned no text' + detail }
    }
    return { ok: true, text: trimmed, durationMs }
  } catch (e) {
    const err = e as { code?: string; message?: string }
    return { ok: false, text: '', durationMs: Date.now() - startedAt, ...(err.code === undefined ? {} : { code: err.code }), error: err.message ?? String(e) }
  } finally { clearTimeout(timer) }
}

export function resolveBtwContextSnapshot(opts: { cfg: () => PluginConfig; sessions: () => { get(id: unknown): unknown } | undefined; activeRun: CommandDeps['activeRun']; sessionId: string }): BtwContextSnapshot {
  const session = opts.sessions()?.get(opts.sessionId) as SessionLike | undefined
  const cwd = typeof session?.header?.cwd === 'string' && session.header.cwd.trim() ? session.header.cwd.trim() : (opts.cfg().workspaceRoot.trim() || process.cwd())
  return { workspaceRoot: cwd, historyText: extractRecentHistory(session), liveProgress: extractLiveRunProgress({ cfg: opts.cfg, activeRun: opts.activeRun } as CommandDeps, opts.sessionId) }
}

export function createBtwServiceForHost(opts: { cfg: () => PluginConfig; bin: () => string | null; pool: AccountPoolManager; catalog: ModelCatalog; semaphore: Semaphore; log: (msg: string) => void; effortUnsupported: () => readonly string[]; onEffortUnsupported: (model: string) => void; sessions: () => { get(id: unknown): unknown } | undefined; activeRun: CommandDeps['activeRun']; agyVersion?: () => string | null; resolveAgyVersion?: () => Promise<string | null> }): BtwService {
  return new BtwService({
    cfg: opts.cfg, catalog: () => opts.catalog,
    resolveContext: (sessionId) => resolveBtwContextSnapshot({ cfg: opts.cfg, sessions: opts.sessions, activeRun: opts.activeRun, sessionId }),
    runOnce: (req) => runAgyOnce({ cfg: opts.cfg, bin: opts.bin, pool: () => opts.pool, ...(opts.agyVersion === undefined ? {} : { agyVersion: opts.agyVersion }), ...(opts.resolveAgyVersion === undefined ? {} : { resolveAgyVersion: opts.resolveAgyVersion }), acquire: (sig) => opts.semaphore.acquire(sig), log: opts.log, effortUnsupported: opts.effortUnsupported, onEffortUnsupported: opts.onEffortUnsupported }, req),
  })
}

export type { BtwOneShotRequest, BtwOneShotResult }

const FORCED_PLAN_TTL_MS = 5 * 60_000
export function createForcedPlanGuard(now: () => number = Date.now): { arm: (sessionId: string) => void; consume: (sessionId: string) => boolean; clear: (sessionId: string) => void } {
  const armed = new Map<string, number>()
  return {
    arm: (id) => { if (id) armed.set(id, now()) },
    consume: (id) => { const ts = armed.get(id); if (ts === undefined) return false; armed.delete(id); return now() - ts <= FORCED_PLAN_TTL_MS },
    clear: (id) => { if (id) armed.delete(id) },
  }
}

export async function requestDshApproval(ctx: Context, req: { sessionKey: string; toolName: string; callId?: string; reason?: string; signal?: AbortSignal }): Promise<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'> {
  try {
    type ApprovalSvc = { request?: (opts: { agent: unknown; toolName: string; callId?: string; reason?: string; signal?: AbortSignal }) => Promise<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'> }
    const approval = ctxSvc<ApprovalSvc>(ctx, 'approval'), agent = ctxSvc<{ get(id: unknown): unknown }>(ctx, 'agents')?.get(req.sessionKey)
    if (typeof approval?.request !== 'function' || !agent) return 'unavailable'
    return await approval.request({ agent, toolName: req.toolName, ...(req.callId ? { callId: req.callId } : {}), ...(req.reason ? { reason: req.reason } : {}), ...(req.signal ? { signal: req.signal } : {}) })
  } catch { return 'unavailable' }
}

export function collectSessionCwds(sessionsSvc: unknown): string[] {
  const list: string[] = []
  try {
    const svc = sessionsSvc as { list?: () => Iterable<{ header?: { cwd?: string } }>; values?: () => Iterable<{ header?: { cwd?: string } }> } | undefined
    for (const s of (typeof svc?.list === 'function' ? svc.list() : typeof svc?.values === 'function' ? svc.values() : [])) {
      if (s?.header?.cwd && !list.includes(s.header.cwd)) list.push(s.header.cwd)
    }
  } catch {}
  return list
}
