import type { AccountPlanTier } from '../../common/pool-types.ts'
import { looksLikeAuthFailure, sleepWithAbort, type PermissionMode } from '../../common/types.ts'

export interface AcpProcessOptions {
  bin: string; cwd: string; env?: NodeJS.ProcessEnv; permissionMode: PermissionMode
  sandbox?: boolean; agent?: string; addDirs?: readonly string[]; preemptAutoUpdate?: boolean
  log?: (msg: string) => void; logDir?: string; logFile?: string; expectedEmail?: string; expectedIsolated?: boolean
}
export interface AcpStdioMcpServer { name: string; command: string; args: string[]; env: Array<{ name: string; value: string }> }
export type AcpSessionOpenStatus = 'cached' | 'resumed' | 'loaded' | 'created'
export interface AcpOpenSessionResult { sessionId: string; status: AcpSessionOpenStatus; resumeFailed: boolean; planTier?: AccountPlanTier }
export interface AcpSessionConfigState { mode: string; model: string; effort: string }
export interface AcpSessionOpsHost {
  request(method: string, params: Record<string, unknown>, timeoutMs?: number, signal?: AbortSignal): Promise<Record<string, unknown>>
  subscribeSession(sessionId: string, listener: (u: Record<string, unknown>) => void): () => void
  rememberModels(sid: string, response: Record<string, unknown>): void
  closeSession(sessionId: string): Promise<void>
  sessionModelsFor(sid: string): ReadonlySet<string> | undefined
}

const AUTH_RPC_RE = /\bauth_required\b|authentication required|invalid_grant|not logged into antigravity/i
const REPLAY_KINDS = new Set(['agent_message_chunk', 'agent_thought_chunk', 'user_message_chunk', 'tool_call', 'tool_call_update'])

export function isAuthRpcError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return looksLikeAuthFailure(msg) || AUTH_RPC_RE.test(msg)
}

export async function restoreAcpSession(
  host: AcpSessionOpsHost, sessionId: string, cwd: string, addDirs?: readonly string[], signal?: AbortSignal, mcpServers: readonly AcpStdioMcpServer[] = [],
): Promise<{ sessionId: string; status: AcpSessionOpenStatus } | null> {
  if (signal?.aborted) throw new Error('ACP session restore aborted')
  const baseParams: Record<string, unknown> = { sessionId, cwd, mcpServers, ...(addDirs?.length ? { additionalDirectories: [...addDirs] } : {}) }
  try {
    const r = await host.request('session/resume', baseParams, 30_000, signal)
    const sid = typeof r.sessionId === 'string' && r.sessionId !== '' ? r.sessionId : sessionId
    host.rememberModels(sid, r)
    return { sessionId: sid, status: 'resumed' }
  } catch (err) {
    if (signal?.aborted || isAuthRpcError(err)) throw err
  }
  let replayed = 0, cachedReadTokens = 0
  const unsub = host.subscribeSession(sessionId, (u) => {
    const kind = typeof u.sessionUpdate === 'string' ? u.sessionUpdate : ''
    if (REPLAY_KINDS.has(kind)) replayed += 1
    if (kind === 'usage_update') {
      const raw = u.cachedReadTokens ?? u.cache_read_tokens ?? u.cached_read_tokens
      if (typeof raw === 'number' && Number.isFinite(raw) && raw > cachedReadTokens) cachedReadTokens = raw
    }
  })
  try {
    const r = await host.request('session/load', baseParams, 30_000, signal)
    const sid = typeof r.sessionId === 'string' && r.sessionId !== '' ? r.sessionId : sessionId
    host.rememberModels(sid, r)
    if (replayed === 0) await sleepWithAbort(300, signal)
    if (signal?.aborted) throw new Error('ACP session/load aborted')
    if (replayed === 0 && cachedReadTokens === 0) { void host.closeSession(sid); return null }
    return { sessionId: sid, status: 'loaded' }
  } catch (err) {
    if (signal?.aborted || isAuthRpcError(err)) throw err
    return null
  } finally { unsub() }
}

async function tryConfigRpc(host: AcpSessionOpsHost, method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<boolean> {
  const ok = await host.request(method, params, 15_000, signal).then(() => true, () => false)
  if (signal?.aborted) throw new Error('ACP session config aborted')
  return ok
}

export async function applyAcpSessionConfig(
  host: AcpSessionOpsHost, sid: string, prev: AcpSessionConfigState | undefined,
  opts: { mode: PermissionMode; model: string; effort: string }, signal?: AbortSignal,
): Promise<AcpSessionConfigState> {
  if (signal?.aborted) throw new Error('ACP session config aborted')
  const { mode, model, effort } = opts
  let appliedMode = prev?.mode ?? ''
  if (prev?.mode !== mode) {
    if (mode !== 'skip') { if (await tryConfigRpc(host, 'session/set_mode', { sessionId: sid, modeId: mode }, signal)) appliedMode = mode }
    else if (prev?.mode && prev.mode !== 'skip') { if (await tryConfigRpc(host, 'session/set_mode', { sessionId: sid, modeId: 'default' }, signal)) appliedMode = 'skip' }
    else appliedMode = 'skip'
  }
  const modelChanged = model !== '' && prev?.model !== model
  let appliedAtomically = false, appliedModel = prev?.model ?? ''
  if (modelChanged) {
    const atomicId = effort !== '' && !model.endsWith('-' + effort) ? `${model}-${effort}` : model
    if (host.sessionModelsFor(sid)?.has(atomicId)) {
      appliedAtomically = await tryConfigRpc(host, 'session/set_model', { sessionId: sid, modelId: atomicId }, signal)
      if (appliedAtomically) appliedModel = model
    }
    if (!appliedAtomically && await tryConfigRpc(host, 'session/set_config_option', { sessionId: sid, configId: 'model', value: model }, signal)) {
      appliedModel = model
    }
  }
  const effortToSend = effort !== '' ? effort : modelChanged ? '' : (prev?.effort ?? '')
  let appliedEffort = appliedAtomically ? effortToSend : (modelChanged ? '' : (prev?.effort ?? ''))
  if (!appliedAtomically && effortToSend !== '' && (modelChanged || prev?.effort !== effortToSend)) {
    if (await tryConfigRpc(host, 'session/set_config_option', { sessionId: sid, configId: 'thought_level', value: effortToSend }, signal)) appliedEffort = effortToSend
  }
  return { mode: appliedMode, model: appliedModel, effort: appliedEffort }
}
