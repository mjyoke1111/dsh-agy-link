import type { AgyEvent, PermissionMode, RawUsage } from '../../common/types.ts'

export interface JsonRpcRequest { jsonrpc: '2.0'; id: number; method: string; params?: Record<string, unknown> }
export interface JsonRpcNotification { jsonrpc: '2.0'; method: string; params?: Record<string, unknown> }
export interface JsonRpcResponse { jsonrpc: '2.0'; id: number; result?: Record<string, unknown>; error?: { code: number; message: string; data?: unknown } }
export interface AvailableCommand { name: string; description: string; inputHint?: string }
export type AcpPermissionOutcome = { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' }
export interface AcpStreamState {
  textSeq: number; thoughtSeq: number; accumulatedText: string; lastUsage: RawUsage; lastContextUsed: number
  toolArgsByCallId: Map<string, { name: string; args: unknown }>; dshApprovalRejections: Set<string>
}

export const createAcpStreamState = (): AcpStreamState => ({
  textSeq: 0, thoughtSeq: 0, accumulatedText: '', lastUsage: {}, lastContextUsed: 0, toolArgsByCallId: new Map(), dshApprovalRejections: new Set(),
})

const ACP_TERMINAL_STATUSES = new Set(['completed', 'failed', 'error', 'cancelled', 'canceled'])
const ACP_CONTENT_MAX_CHARS = 20_000, MAX_TOOL_ARGS_CACHE = 512, TRAILING_WS_RE = /\s+$/
const DSH_REJECT_REASON = 'DSH approval rejected this call. The `never` session policy rejects all approval requests. Use an approval-enabled session preset if you want to review future requests.'
const USAGE_KEY_PAIRS: ReadonlyArray<[keyof RawUsage, string, string]> = [
  ['input_tokens', 'inputTokens', 'input_tokens'], ['output_tokens', 'outputTokens', 'output_tokens'],
  ['cache_read_tokens', 'cachedReadTokens', 'cache_read_tokens'], ['cache_write_tokens', 'cachedWriteTokens', 'cache_write_tokens'],
  ['thinking_tokens', 'thoughtTokens', 'thinking_tokens'], ['total_tokens', 'totalTokens', 'total_tokens'],
]

const asObj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
export const isAcpTerminalStatus = (rawStatus: string | undefined): boolean => Boolean(rawStatus && ACP_TERMINAL_STATUSES.has(rawStatus))

const clipContent = (text: string): string => {
  const t = text.replace(TRAILING_WS_RE, '')
  return t.length > ACP_CONTENT_MAX_CHARS ? t.slice(0, ACP_CONTENT_MAX_CHARS) + '\n…' : t
}

function renderAcpContentBlock(item: unknown): string {
  const it = asObj(item)
  if (!it) return typeof item === 'string' ? item : ''
  const type = typeof it.type === 'string' ? it.type : ''
  if (type === 'content') { const inner = asObj(it.content); if (inner) return renderAcpContentBlock(inner) }
  if (type === 'text' && typeof it.text === 'string') return it.text
  if (type === 'diff') {
    const p = typeof it.path === 'string' ? it.path : '', o = typeof it.oldText === 'string' ? it.oldText : '', n = typeof it.newText === 'string' ? it.newText : ''
    return [p ? `--- ${p} ---` : '--- diff ---', ...(o ? o.split('\n').map((l) => '-' + l) : []), ...(n ? n.split('\n').map((l) => '+' + l) : [])].join('\n')
  }
  if (type === 'terminal') { const exit = num(it.exitCode); return (exit !== undefined && exit !== 0 ? `[exit code ${exit}]\n` : '') + (typeof it.output === 'string' ? it.output : '') }
  if (type === 'resource_link' || type === 'resource') {
    const name = typeof it.name === 'string' ? it.name : (typeof it.title === 'string' ? it.title : ''), uri = typeof it.uri === 'string' ? it.uri : ''
    return `[${name || 'resource'}]${uri ? ' ' + uri : ''}`
  }
  if (type === 'image') return '[image]'
  const nested = asObj(it.content)
  return nested && typeof nested.text === 'string' ? nested.text : (typeof it.text === 'string' ? it.text : '')
}

export function extractAcpToolOutput(update: Record<string, unknown>): string | undefined {
  if (typeof update.rawOutput === 'string') return update.rawOutput
  const ro = asObj(update.rawOutput)
  if (ro) {
    if (typeof ro.output === 'string' && ro.output !== '') return ro.output
    if (typeof ro.text === 'string' && ro.text !== '') return ro.text
    if (typeof ro.result === 'string' && ro.result !== '') return ro.result
  }
  if (Array.isArray(update.content)) {
    const parts = update.content.map(renderAcpContentBlock).filter(Boolean).map(clipContent)
    if (parts.length > 0) return parts.join('\n')
  }
  if (ro) {
    if (typeof ro.output === 'string') return ro.output
    if (typeof ro.text === 'string') return ro.text
    if (typeof ro.result === 'string') return ro.result
    try { return JSON.stringify(ro) } catch { return undefined }
  }
  return undefined
}

function extractAcpToolError(update: Record<string, unknown>, status: string): string | undefined {
  const ro = asObj(update.rawOutput)
  if (typeof ro?.error === 'string' && ro.error !== '') return ro.error
  const errObj = asObj(ro?.error)
  if (typeof errObj?.message === 'string' && errObj.message !== '') return errObj.message
  if (status === 'failed') return extractAcpToolOutput(update) || 'tool execution failed'
  return status === 'cancelled' || status === 'canceled' ? 'tool execution canceled' : undefined
}

export function extractAvailableCommands(update: Record<string, unknown>): AvailableCommand[] | null {
  if (update.sessionUpdate !== 'available_commands_update' || !Array.isArray(update.availableCommands)) return null
  const out: AvailableCommand[] = []
  for (const item of update.availableCommands) {
    const o = asObj(item), name = typeof o?.name === 'string' ? o.name.trim() : ''
    if (!name) continue
    const hint = typeof asObj(o?.input)?.hint === 'string' ? (asObj(o?.input)!.hint as string).trim() : ''
    out.push({ name, description: typeof o?.description === 'string' ? o.description.trim() : '', ...(hint ? { inputHint: hint } : {}) })
  }
  return out
}

export function acpUpdateToAgyEvents(sessionId: string, update: Record<string, unknown>, state: AcpStreamState): AgyEvent[] {
  const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
  if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
    const content = asObj(update.content)
    if (content?.type !== 'text' || typeof content.text !== 'string' || !content.text) return []
    if (kind === 'agent_thought_chunk') return [{ kind: 'step', stepKey: `acp-thought-${state.thoughtSeq}`, stepKind: 'thinking', text: content.text, conversationId: sessionId }]
    state.accumulatedText += content.text
    const hasMetrics = state.lastUsage.output_tokens !== undefined || state.lastUsage.cache_read_tokens !== undefined || state.lastUsage.thinking_tokens !== undefined
    return [{ kind: 'step', stepKey: `acp-text-${state.textSeq}`, stepKind: 'text', fragment: true, text: content.text, conversationId: sessionId, ...(hasMetrics ? { usage: { ...state.lastUsage } } : {}) }]
  }
  if (kind === 'usage_update') {
    const used = num(update.used); if (used !== undefined) state.lastContextUsed = used
    const d = acpUsageToRawUsage(update)
    if (d.output_tokens !== undefined || d.cache_read_tokens !== undefined || d.cache_write_tokens !== undefined || d.thinking_tokens !== undefined) state.lastUsage = { ...state.lastUsage, ...d }
    return []
  }
  if (kind === 'tool_call' || kind === 'tool_call_update') {
    const callId = typeof update.toolCallId === 'string' && update.toolCallId ? update.toolCallId : `acp-tc-${Date.now()}`
    const prev = state.toolArgsByCallId.get(callId)
    const name = typeof update.name === 'string' && update.name ? update.name : (prev?.name ?? (typeof update.title === 'string' ? update.title : 'tool'))
    const args = update.rawInput ?? update.args ?? prev?.args ?? {}
    if (state.toolArgsByCallId.has(callId)) state.toolArgsByCallId.delete(callId)
    else if (state.toolArgsByCallId.size >= MAX_TOOL_ARGS_CACHE) { const oldest = state.toolArgsByCallId.keys().next().value; if (oldest !== undefined) state.toolArgsByCallId.delete(oldest) }
    state.toolArgsByCallId.set(callId, { name, args })
    const rawStatus = typeof update.status === 'string' ? update.status.toLowerCase() : ''
    const stepState = rawStatus === 'completed' ? 'DONE' : (rawStatus === 'failed' || rawStatus === 'error') ? 'ERROR' : (rawStatus === 'cancelled' || rawStatus === 'canceled') ? 'CANCELED' : 'ACTIVE'
    if (stepState !== 'ACTIVE') { state.textSeq++; state.thoughtSeq++ }
    const output = stepState !== 'ACTIVE' ? extractAcpToolOutput(update) : undefined
    let error = stepState === 'ERROR' || stepState === 'CANCELED' ? extractAcpToolError(update, rawStatus) : undefined
    if (stepState !== 'ACTIVE' && state.dshApprovalRejections.delete(callId) && stepState !== 'DONE') error = error ? `${DSH_REJECT_REASON}\n\n${error}` : DSH_REJECT_REASON
    return [{
      kind: 'step', stepKey: callId, stepKind: 'tool', state: stepState, ...(rawStatus ? { rawStatus } : {}),
      text: output ?? '', conversationId: sessionId, tool: { name, args, ...(output !== undefined ? { output } : {}), ...(error !== undefined ? { error } : {}) }, raw: update,
    }]
  }
  return []
}

export function acpUsageToRawUsage(u: unknown): RawUsage {
  const o = asObj(u), out: RawUsage = {}
  if (!o) return out
  for (const [dst, k1, k2] of USAGE_KEY_PAIRS) { const v = num(o[k1]) ?? num(o[k2]); if (v !== undefined) out[dst] = v }
  return out
}

export function acpPromptResultToAgyEvent(sessionId: string, result: Record<string, unknown>, accumulatedText: string, fallbackContextUsed?: number): AgyEvent {
  const stopReason = typeof result.stopReason === 'string' ? result.stopReason : 'end_turn'
  const isCancelled = stopReason === 'cancelled' || stopReason === 'canceled', rawErr = result.error, errObj = asObj(rawErr)
  const extractedErr = typeof rawErr === 'string' && rawErr ? rawErr : typeof errObj?.message === 'string' && errObj.message ? errObj.message : isCancelled ? 'ACP prompt cancelled' : undefined
  const ok = stopReason !== 'error' && stopReason !== 'refusal' && !isCancelled && extractedErr === undefined
  const usage = acpUsageToRawUsage(result.usage)
  if (Object.keys(usage).length === 0 && typeof fallbackContextUsed === 'number' && fallbackContextUsed > 0) usage.input_tokens = fallbackContextUsed
  return { kind: 'result', conversationId: sessionId, ok, response: accumulatedText, ...(!ok && extractedErr ? { error: extractedErr } : {}), usage, raw: result }
}

export function describePermissionRequest(params: Record<string, unknown>): { toolName: string; callId?: string; reason?: string } {
  const tc = asObj(params.toolCall)
  const rawTitle = typeof tc?.title === 'string' ? tc.title.trim() : '', rawName = typeof tc?.name === 'string' ? tc.name.trim() : '', rawKind = typeof tc?.kind === 'string' ? tc.kind.trim() : ''
  const toolName = rawName || rawTitle || rawKind || 'agy_permission'
  const callId = [tc?.toolCallId, tc?.callId, tc?.id].find((v): v is string => typeof v === 'string' && v.trim() !== '')?.trim()
  const inputSummary = tc?.rawInput !== undefined ? JSON.stringify(tc.rawInput).slice(0, 320) : ''
  const reasonParts = [rawTitle && rawTitle !== toolName ? rawTitle : '', inputSummary && inputSummary !== '{}' ? inputSummary : ''].filter(Boolean)
  return { toolName, ...(callId ? { callId } : {}), ...(reasonParts.length > 0 ? { reason: reasonParts.join(' — ') } : {}) }
}

export function resolvePermissionOutcome(params: Record<string, unknown>, decision: 'allow' | 'allow-always' | 'deny' | 'cancel'): AcpPermissionOutcome {
  if (decision === 'cancel') return { outcome: 'cancelled' }
  const parsed = (Array.isArray(params.options) ? params.options : []).map(asObj).filter((x): x is Record<string, unknown> => x !== null && typeof x.optionId === 'string')
  const kinds = decision === 'deny' ? ['reject_once', 'reject_always', 'deny'] : decision === 'allow-always' ? ['allow_always', 'allow_once', 'allow'] : ['allow_once', 'allow_always', 'allow']
  for (const k of kinds) { const hit = parsed.find((o) => o.kind === k); if (hit) return { outcome: 'selected', optionId: String(hit.optionId) } }
  return { outcome: 'cancelled' }
}

export const pickPermissionOption = (params: Record<string, unknown>, mode: PermissionMode): AcpPermissionOutcome =>
  resolvePermissionOutcome(params, mode === 'plan' ? 'deny' : (mode === 'skip' || mode === 'auto') ? 'allow-always' : 'allow')
