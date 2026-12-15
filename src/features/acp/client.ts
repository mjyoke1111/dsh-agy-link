import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { frameNdjsonChunk } from '../../common/native-fast.ts'
import { parseAcpPlanTier } from '../../common/plan-tier.ts'
import type { AccountPlanTier } from '../../common/pool-types.ts'
import { raceAbort, type PermissionMode } from '../../common/types.ts'
import { preemptAgyAutoUpdate } from '../../host/auto-updater.ts'
import { consoleOutputEncoding, makeLineDecoder } from '../../runtime/agy/console.ts'
import { withAgyQuietEnv } from '../../runtime/agy/env.ts'
import { killTree } from '../../runtime/agy/process.ts'
import { awaitAuthEvidence, classifyIdentity, readAuthEmailFromLog, type AuthEvidence } from './identity.ts'
import { describePermissionRequest, extractAvailableCommands, pickPermissionOption, resolvePermissionOutcome, type AcpPermissionOutcome, type AvailableCommand, type JsonRpcResponse } from './protocol.ts'
import { collectAdvertisedModelIds } from './session-models.ts'
import { applyAcpSessionConfig, restoreAcpSession, type AcpOpenSessionResult, type AcpProcessOptions, type AcpSessionConfigState, type AcpSessionOpenStatus, type AcpSessionOpsHost, type AcpStdioMcpServer } from './session-ops.ts'
import { buildAcpSpawnArgs, resolveAcpLogFile, spawnAcpChild } from './spawn.ts'
import { runAcpTurn, type AcpPromptOptions } from './turn.ts'

export type { AcpOpenSessionResult, AcpProcessOptions, AcpSessionOpenStatus } from './session-ops.ts'

const STDERR_MAX_CHARS = 256 * 1024, STDOUT_LINE_MAX_CHARS = 32 * 1024 * 1024

interface PendingRpc {
  resolve: (res: Record<string, unknown>) => void; reject: (err: Error) => void
  timer?: NodeJS.Timeout; cleanup?: () => void; method: string; sessionId?: string
}

export class AcpProcess extends EventEmitter {
  private child: ChildProcess | null = null; private nextId = 1
  private readonly pending = new Map<number, PendingRpc>()
  private readonly sessionListeners = new Map<string, Set<(u: Record<string, unknown>) => void>>()
  private readonly permissionHandlers = new Map<string, (params: Record<string, unknown>) => Promise<AcpPermissionOutcome | null>>()
  private readonly permissionDeniers = new Map<string, (toolName: string) => boolean>()
  private readonly openSessions = new Set<string>()
  private readonly sessionConfigs = new Map<string, AcpSessionConfigState>()
  private readonly sessionModels = new Map<string, Set<string>>()
  private readonly rebuiltSessions = new Set<string>()
  private buffer = ''; private droppingOversizedLine = false
  private stderrBuffer = ''; private stderrStart = 0; private stderrEnd = 0
  private logFile: string | null = null; private authEmail: string | null = null
  private identityProbeDone = false; private identityProbe: Promise<AuthEvidence> | null = null
  private alive = false; private supportsInlineImages = false; private supportsSysPromptAppend = false
  private activePrompts = 0; private availableCommands: AvailableCommand[] = []
  private observedTier: AccountPlanTier | undefined; private initPromise: Promise<Record<string, unknown>> | null = null
  readonly processRoute: string | undefined
  lastUsedAt = Date.now()

  constructor(private readonly opts: AcpProcessOptions) { super(); this.processRoute = opts.env?.DSH_MCP_ROUTE }

  isAlive(): boolean { return this.alive && this.child !== null }
  get advertisedCommands(): readonly AvailableCommand[] { return this.availableCommands }
  get observedPlanTier(): AccountPlanTier | undefined { return this.observedTier }
  hasActivePrompt(): boolean { return this.activePrompts > 0 }
  get pid(): number | null { return this.child?.pid ?? null }
  get isBusy(): boolean { for (const p of this.pending.values()) if (p.method === 'session/prompt') return true; return false }
  hasPendingPromptFor(sid: string): boolean { for (const p of this.pending.values()) if (p.method === 'session/prompt' && p.sessionId === sid) return true; return false }
  get sessionCount(): number { return this.openSessions.size }
  get stderr(): string { return this.stderrBuffer.slice(-4096) }
  stderrOffset(): number { return this.stderrEnd }
  readStderrSince(offset: number): string { const from = Math.max(offset, this.stderrStart); return from >= this.stderrEnd ? '' : this.stderrBuffer.slice(from - this.stderrStart) }
  get logFilePath(): string | null { return this.logFile }
  get supportsImageBlocks(): boolean { return this.supportsInlineImages }
  get supportsSystemPromptAppend(): boolean { return this.supportsSysPromptAppend }
  get advertisedModelIds(): string[] { const out = new Set<string>(); for (const ids of this.sessionModels.values()) for (const id of ids) out.add(id); return [...out] }
  hasOpenSession(sid: string): boolean { return this.openSessions.has(sid) }
  consumeRebuiltSession(sid: string): boolean { return this.rebuiltSessions.delete(sid) }
  cancelSession(sessionId: string): void { this.notify('session/cancel', { sessionId }) }

  readAuthEmail(): string | null {
    if (this.authEmail !== null) return this.authEmail
    const email = readAuthEmailFromLog(this.logFile)
    if (email !== null) this.authEmail = email
    return email
  }

  private appendStderr(text: string): void {
    if (!text) return
    this.stderrBuffer += text; this.stderrEnd += text.length
    if (this.stderrBuffer.length > STDERR_MAX_CHARS) {
      const drop = this.stderrBuffer.length - STDERR_MAX_CHARS
      this.stderrBuffer = this.stderrBuffer.slice(drop); this.stderrStart += drop
    }
  }

  subscribeSession(sessionId: string, listener: (u: Record<string, unknown>) => void): () => void {
    let set = this.sessionListeners.get(sessionId)
    if (!set) { set = new Set(); this.sessionListeners.set(sessionId, set) }
    set.add(listener)
    return () => { const cur = this.sessionListeners.get(sessionId); if (cur) { cur.delete(listener); if (cur.size === 0) this.sessionListeners.delete(sessionId) } }
  }

  private ensureStarted(): void {
    if (this.child !== null) return
    const env = withAgyQuietEnv(this.opts.env ?? process.env)
    if (this.opts.preemptAutoUpdate !== false) preemptAgyAutoUpdate(env)
    this.logFile ??= resolveAcpLogFile(this.opts.logFile, this.opts.logDir)
    const child = spawnAcpChild(this.opts, buildAcpSpawnArgs(this.opts, this.logFile), env)
    this.child = child; this.alive = true
    child.stdin?.on('error', () => {})
    const outDec = makeLineDecoder(consoleOutputEncoding()), errDec = makeLineDecoder(consoleOutputEncoding())
    child.stdout?.on('data', (chunk: Buffer) => this.consumeStdout(outDec.push(chunk)))
    child.stderr?.on('data', (chunk: Buffer) => this.appendStderr(errDec.push(chunk)))
    child.on('close', (code, sig) => {
      this.consumeStdout(outDec.flush() + '\n'); this.appendStderr(errDec.flush())
      this.alive = false; this.child = null; this.initPromise = null; this.buffer = ''; this.droppingOversizedLine = false
      const tail = this.stderr.slice(-240).trim()
      const err = new Error(`agy acp exited (code=${String(code)}, signal=${String(sig)})${tail ? `: ${tail}` : ''}`)
      for (const p of this.pending.values()) { if (p.timer) clearTimeout(p.timer); p.cleanup?.(); p.reject(err) }
      this.pending.clear(); this.openSessions.clear(); this.sessionConfigs.clear(); this.sessionModels.clear()
      this.rebuiltSessions.clear(); this.sessionListeners.clear(); this.permissionHandlers.clear(); this.permissionDeniers.clear()
      this.emit('exit', code, sig)
    })
    child.on('error', (err) => { this.alive = false; this.appendStderr(String(err)) })
  }

  private consumeStdout(text: string): void {
    if (!text) return
    const framed = frameNdjsonChunk(this.buffer, text, STDOUT_LINE_MAX_CHARS, this.droppingOversizedLine)
    this.buffer = framed.remainder
    this.droppingOversizedLine = framed.droppingOversized
    if (framed.droppedCount > 0) {
      this.opts.log?.(`[acp] stdout line exceeded ${STDOUT_LINE_MAX_CHARS} chars without newline — discarding oversized frame`)
    }
    for (const line of framed.lines) this.handleLine(line)
  }

  private handleLine(line: string): void {
    let msg: Record<string, unknown>
    try { msg = JSON.parse(line) as Record<string, unknown> } catch { return }
    this.lastUsedAt = Date.now()
    if ((typeof msg.id === 'number' || typeof msg.id === 'string') && typeof msg.method === 'string') {
      this.handleServerRequest(msg.id, msg.method, (msg.params ?? {}) as Record<string, unknown>); return
    }
    if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id); if (!p) return
      this.pending.delete(msg.id); if (p.timer) clearTimeout(p.timer); p.cleanup?.()
      const resp = msg as unknown as JsonRpcResponse
      if (resp.error) p.reject(new Error(resp.error.message || `ACP error ${resp.error.code}`)); else p.resolve(resp.result ?? {})
      return
    }
    if (msg.method === 'session/update' && msg.params && typeof msg.params === 'object') {
      const params = msg.params as { sessionId?: unknown; update?: unknown }
      const sid = typeof params.sessionId === 'string' ? params.sessionId : ''
      const update = params.update && typeof params.update === 'object' ? (params.update as Record<string, unknown>) : null
      if (sid && update) {
        const cmds = extractAvailableCommands(update); if (cmds !== null) this.availableCommands = cmds
        const set = this.sessionListeners.get(sid); if (set) for (const cb of [...set]) { try { cb(update) } catch { /* isolate listener */ } }
      }
    }
  }

  setPermissionHandler(sid: string, handler: (params: Record<string, unknown>) => Promise<AcpPermissionOutcome | null>): () => void {
    this.permissionHandlers.set(sid, handler)
    return () => { if (this.permissionHandlers.get(sid) === handler) this.permissionHandlers.delete(sid) }
  }
  setPermissionDenier(sid: string, deny: (toolName: string) => boolean): () => void {
    this.permissionDeniers.set(sid, deny)
    return () => { if (this.permissionDeniers.get(sid) === deny) this.permissionDeniers.delete(sid) }
  }

  private safeWriteLine(payload: unknown): void { try { if (this.alive) this.writeLine(payload) } catch { /* pipe closed */ } }

  private handleServerRequest(id: number | string, method: string, params: Record<string, unknown>): void {
    if (method !== 'session/request_permission') { this.safeWriteLine({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unsupported client method: ${method}` } }); return }
    const sid = typeof params.sessionId === 'string' ? params.sessionId : ''
    if (sid && this.permissionDeniers.get(sid)?.(describePermissionRequest(params).toolName)) {
      this.safeWriteLine({ jsonrpc: '2.0', id, result: { outcome: resolvePermissionOutcome(params, 'deny') } }); return
    }
    const handler = sid ? this.permissionHandlers.get(sid) : undefined
    if (handler && this.opts.permissionMode !== 'skip' && this.opts.permissionMode !== 'plan') {
      void handler(params).then(
        (outcome) => { this.safeWriteLine({ jsonrpc: '2.0', id, result: { outcome: outcome ?? pickPermissionOption(params, this.opts.permissionMode) } }) },
        () => { this.safeWriteLine({ jsonrpc: '2.0', id, result: { outcome: { outcome: 'cancelled' } } }) },
      )
      return
    }
    this.safeWriteLine({ jsonrpc: '2.0', id, result: { outcome: pickPermissionOption(params, this.opts.permissionMode) } })
  }

  private writeLine(payload: unknown): void {
    if (!this.child?.stdin || !this.alive) throw new Error('agy acp process is not running')
    this.child.stdin.write(JSON.stringify(payload) + '\n')
  }

  request(method: string, params: Record<string, unknown>, timeoutMs = 60_000, signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (signal?.aborted) return Promise.reject(new Error(`ACP request ${method} aborted`))
    this.ensureStarted(); this.lastUsedAt = Date.now()
    const id = this.nextId++, sessionId = typeof params.sessionId === 'string' && params.sessionId ? params.sessionId : undefined
    return new Promise((resolve, reject) => {
      const onAbort = () => { if (this.pending.delete(id)) { if (timer) clearTimeout(timer); reject(new Error(`ACP request ${method} aborted`)) } }
      const cleanup = () => { signal?.removeEventListener('abort', onAbort) }
      signal?.addEventListener('abort', onAbort, { once: true })
      const timer = timeoutMs > 0 ? setTimeout(() => { if (this.pending.delete(id)) { cleanup(); reject(new Error(`ACP request ${method} timed out after ${timeoutMs}ms`)) } }, timeoutMs) : undefined
      timer?.unref?.()
      this.pending.set(id, { resolve, reject, method, cleanup, ...(timer ? { timer } : {}), ...(sessionId ? { sessionId } : {}) })
      try { this.writeLine({ jsonrpc: '2.0', id, method, params }) }
      catch (e) { this.pending.delete(id); if (timer) clearTimeout(timer); cleanup(); reject(e instanceof Error ? e : new Error(String(e))) }
    })
  }

  notify(method: string, params: Record<string, unknown>): void {
    if (!this.alive || !this.child) return
    this.lastUsedAt = Date.now()
    try { this.writeLine({ jsonrpc: '2.0', method, params }) } catch { /* ignore */ }
  }

  async ensureInitialized(signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (signal?.aborted) throw new Error('ACP initialize aborted')
    this.initPromise ??= this.request('initialize', { protocolVersion: 1, clientCapabilities: {} }, 25_000).then((res) => {
      const caps = (res.agentCapabilities ?? res.capabilities) as { promptCapabilities?: { image?: unknown }; _meta?: { antigravity?: { systemPrompt?: { append?: unknown } } } } | undefined
      this.supportsInlineImages = caps?.promptCapabilities?.image === true
      this.supportsSysPromptAppend = caps?._meta?.antigravity?.systemPrompt?.append === true
      return res
    }).catch((err) => { this.initPromise = null; throw err })
    return raceAbort(this.initPromise, signal, 'ACP initialize aborted')
  }

  private sessionOpsHost(): AcpSessionOpsHost {
    return {
      request: (m, p, t, s) => this.request(m, p, t, s), subscribeSession: (sid, l) => this.subscribeSession(sid, l),
      rememberModels: (sid, r) => this.rememberModels(sid, r), closeSession: (sid) => this.closeSession(sid), sessionModelsFor: (sid) => this.sessionModels.get(sid),
    }
  }

  async openSession(opts: {
    cwd: string; resumeId?: string; addDirs?: readonly string[]; model?: string; effort?: string
    mode?: PermissionMode; systemPromptAppend?: string; signal?: AbortSignal; mcpServers?: readonly AcpStdioMcpServer[]
  }): Promise<AcpOpenSessionResult> {
    if (opts.signal?.aborted) throw new Error('ACP openSession aborted')
    await this.ensureInitialized(opts.signal)
    let sid = '', status: AcpSessionOpenStatus = 'created', resumeFailed = false
    if (opts.resumeId) {
      if (this.openSessions.has(opts.resumeId)) { sid = opts.resumeId; status = 'cached' }
      else {
        const restored = await restoreAcpSession(this.sessionOpsHost(), opts.resumeId, opts.cwd, opts.addDirs, opts.signal, opts.mcpServers)
        if (restored) { sid = restored.sessionId; status = restored.status } else resumeFailed = true
      }
    }
    if (!sid) {
      const params: Record<string, unknown> = { cwd: opts.cwd, mcpServers: opts.mcpServers ?? [] }
      if (opts.addDirs?.length) params.additionalDirectories = [...opts.addDirs]
      if (this.supportsSysPromptAppend && opts.systemPromptAppend?.trim()) params._meta = { antigravity: { systemPrompt: { append: opts.systemPromptAppend } } }
      const r = await this.request('session/new', params, 30_000, opts.signal)
      sid = typeof r.sessionId === 'string' ? r.sessionId : ''
      if (!sid) throw new Error('ACP session/new returned empty sessionId')
      this.rememberModels(sid, r)
      if (opts.resumeId && sid !== opts.resumeId) this.rebuiltSessions.add(sid)
    }
    this.openSessions.add(sid)
    this.sessionConfigs.set(sid, await applyAcpSessionConfig(this.sessionOpsHost(), sid, this.sessionConfigs.get(sid), {
      mode: opts.mode ?? this.opts.permissionMode, model: opts.model?.trim() ?? '', effort: opts.effort?.trim() ?? '',
    }, opts.signal))
    await this.assertIdentity(opts.signal)
    return { sessionId: sid, status, resumeFailed, ...(this.observedTier !== undefined ? { planTier: this.observedTier } : {}) }
  }

  private rememberModels(sid: string, r: Record<string, unknown>): void {
    const ids = collectAdvertisedModelIds(r); if (ids.size > 0) this.sessionModels.set(sid, ids)
    const tier = parseAcpPlanTier(r); if (tier !== undefined) this.observedTier = tier
  }

  private async assertIdentity(signal?: AbortSignal): Promise<void> {
    const expected = (this.opts.expectedEmail ?? '').trim().toLowerCase()
    if (!expected) return
    if (this.authEmail !== null) { if (this.authEmail !== expected) throw new Error(`ACP identity mismatch: agy authenticated as ${this.authEmail}, expected ${expected}`); return }
    if (this.identityProbeDone) return
    if (signal?.aborted) throw new Error('ACP identity probe aborted')
    this.identityProbe ??= awaitAuthEvidence(this.logFile, () => this.isAlive()).finally(() => { this.identityProbeDone = true })
    const evidence = await raceAbort(this.identityProbe, signal, 'ACP identity probe aborted')
    const verdict = classifyIdentity(evidence, expected, this.opts.expectedIsolated === true)
    if (verdict.kind === 'mismatch' || verdict.kind === 'unproven') throw new Error(verdict.message)
    if (evidence.email !== null) this.authEmail = evidence.email
  }

  async prompt(opts: AcpPromptOptions): Promise<Record<string, unknown>> {
    this.activePrompts++
    try { return await runAcpTurn(this, this.supportsInlineImages ? opts : { ...opts, images: undefined }) }
    finally { this.activePrompts--; if (!this.hasActivePrompt()) { this.lastUsedAt = Date.now(); this.emit('idle') } }
  }

  async closeSession(sid: string): Promise<void> {
    for (const m of [this.openSessions, this.sessionConfigs, this.sessionModels, this.rebuiltSessions, this.sessionListeners, this.permissionHandlers, this.permissionDeniers]) m.delete(sid)
    if (this.isAlive()) await this.request('session/close', { sessionId: sid }, 10_000).catch(() => undefined)
  }

  async closeGracefully(timeoutMs: number): Promise<void> {
    if (!this.isAlive()) { this.close(); return }
    try { this.child?.stdin?.end() } catch { /* ignore */ }
    const exited = await new Promise<boolean>((resolve) => {
      const onExit = () => { clearTimeout(timer); resolve(true) }
      const timer = setTimeout(() => { this.off('exit', onExit); resolve(false) }, timeoutMs); timer.unref?.()
      this.once('exit', onExit)
    })
    if (!exited) this.close(); else this.alive = false
  }

  close(): void {
    this.alive = false; const c = this.child; this.child = null; this.initPromise = null
    if (!c) return
    try { c.stdin?.end() } catch { /* ignore */ }
    killTree(c)
  }
}
