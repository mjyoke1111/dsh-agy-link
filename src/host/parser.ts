import { extractAuthUrl, looksLikeAuthFailure, type AgyEvent, type AgyStepKind, type AgyToolInfo, type RawUsage } from '../common/types.ts'

const TEXT_TYPES = new Set(['agent_text', 'agenttext', 'text', 'model_response', 'modelresponse', 'message', 'response_text', 'agent_response', 'agentresponse'])
const THINKING_TYPES = new Set(['thinking', 'thought', 'reasoning'])
const TOOL_TYPES = new Set(['tool_call', 'toolcall', 'tool', 'tool_use', 'tooluse', 'tool_run', 'toolrun', 'function_call'])
const SUBAGENT_TYPES = new Set(['subagent', 'subagent_message', 'subagent_result'])
const USER_INPUT_TYPES = new Set(['user_input', 'userinput', 'user_message'])
const NUMERIC_TYPES: Record<number, AgyStepKind> = { 14: 'thinking', 15: 'text', 23: 'title', 5: 'tool', 7: 'tool', 8: 'tool', 9: 'tool', 17: 'tool', 21: 'tool', 33: 'tool', 101: 'tool', 132: 'tool', 138: 'tool', 139: 'tool' }

function pick(obj: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const k of keys) { const v = obj[k]; if (v !== undefined && v !== null) return v }
  return undefined
}

function normalizeStepKind(v: unknown): AgyStepKind {
  if (typeof v === 'number') return NUMERIC_TYPES[v] ?? 'unknown'
  if (typeof v !== 'string') return 'unknown'
  const s = v.toLowerCase()
  if (TEXT_TYPES.has(s)) return 'text'
  if (THINKING_TYPES.has(s)) return 'thinking'
  if (TOOL_TYPES.has(s)) return 'tool'
  if (s === 'title') return 'title'
  if (SUBAGENT_TYPES.has(s)) return 'subagent'
  return USER_INPUT_TYPES.has(s) ? 'user-input' : 'unknown'
}

function extractText(obj: Record<string, unknown>): string {
  const direct = pick(obj, ['text', 'content', 'agent_text', 'agentText', 'output_text', 'payload_text'])
  if (typeof direct === 'string') return direct
  const payload = obj.payload ?? obj.step_payload ?? obj.stepPayload
  if (payload && typeof payload === 'object') {
    const inner = pick(payload as Record<string, unknown>, ['text', 'content', 'agent_text', 'agentText'])
    if (typeof inner === 'string') return inner
  }
  return ''
}

function extractTool(obj: Record<string, unknown>): AgyToolInfo | undefined {
  const info = pick(obj, ['tool_info', 'toolInfo', 'tool', 'tool_call', 'toolCall'])
  const src = info && typeof info === 'object' ? (info as Record<string, unknown>) : obj
  const name = pick(src, ['name', 'tool_name', 'toolName', 'canonical_name'])
  if (typeof name !== 'string' || !name) return undefined
  const args = pick(src, ['parameters', 'params', 'input', 'args', 'input_json', 'inputJson']), output = pick(src, ['output', 'result', 'output_text'])
  const errObj = src.error
  const error = typeof errObj === 'string' ? errObj : errObj && typeof errObj === 'object' && typeof (errObj as Record<string, unknown>).message === 'string' && (errObj as Record<string, unknown>).message ? ((errObj as Record<string, unknown>).message as string) : undefined
  return { name, args, output, ...(error !== undefined ? { error } : {}) }
}

function parseUsage(v: unknown): RawUsage {
  if (!v || typeof v !== 'object') return {}
  const o = v as Record<string, unknown>, num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined), out: RawUsage = {}
  const set = (k: keyof RawUsage, val: number | undefined) => { if (val !== undefined) out[k] = val }
  set('input_tokens', num(o.input_tokens) ?? num(o.inputTokens) ?? num(o.prompt_tokens))
  set('output_tokens', num(o.output_tokens) ?? num(o.outputTokens) ?? num(o.completion_tokens))
  set('thinking_tokens', num(o.thinking_tokens) ?? num(o.thinkingTokens) ?? num(o.reasoning_tokens))
  set('cache_read_tokens', num(o.cache_read_tokens) ?? num(o.cacheReadTokens) ?? num(o.cached_tokens) ?? num(o.cache_read_input_tokens))
  set('cache_write_tokens', num(o.cache_write_tokens) ?? num(o.cacheWriteTokens) ?? num(o.cache_creation_input_tokens))
  set('total_tokens', num(o.total_tokens) ?? num(o.totalTokens))
  return out
}

export function classifyEvent(obj: unknown, seq: number): AgyEvent | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined
  const o = obj as Record<string, unknown>, evt = typeof o.event === 'string' ? o.event : typeof o.type === 'string' ? o.type : ''
  if (evt === 'init' || evt === 'initialized') {
    const initSrc = o.init && typeof o.init === 'object' && !Array.isArray(o.init) ? (o.init as Record<string, unknown>) : {}
    const cid = pick(o, ['conversation_id', 'conversationId', 'session_id', 'sessionId']) ?? pick(initSrc, ['conversation_id', 'conversationId'])
    const model = pick(o, ['model', 'model_name', 'modelName']) ?? pick(initSrc, ['model', 'model_name', 'modelName'])
    return { kind: 'init', ...(typeof cid === 'string' && cid ? { conversationId: cid } : {}), ...(typeof model === 'string' ? { model } : {}), raw: o }
  }
  if (evt === 'step_update' || evt === 'step' || evt === 'stepUpdate') {
    const nested = o.step_update ?? o.stepUpdate ?? o.step
    const su = nested && typeof nested === 'object' && !Array.isArray(nested) ? (nested as Record<string, unknown>) : {}
    const src = Object.keys(su).length > 0 ? su : o
    const idxV = pick(src, ['step_index', 'stepIndex', 'idx', 'index', 'step_idx', 'stepIdx', 'id', 'step_id', 'stepId'])
    const stepKey = typeof idxV === 'number' || typeof idxV === 'string' ? String(idxV) : String(seq)
    const stepKind = normalizeStepKind(pick(src, ['step_type', 'stepType', 'type']))
    const toolInfo = stepKind === 'tool' ? extractTool(src) : undefined
    const deltaRaw = src.text_delta ?? src.textDelta, delta = typeof deltaRaw === 'string' ? deltaRaw : undefined
    const text = delta !== undefined ? delta : extractText(src), stateV = pick(src, ['state'])
    if (toolInfo) {
      if (stateV === 'ERROR' && !toolInfo.error) toolInfo.error = 'tool execution failed'
      else if ((stateV === 'CANCELED' || stateV === 'CANCELLED') && !toolInfo.error) toolInfo.error = 'tool execution canceled'
      if (stateV === 'RUNNING' && toolInfo.output === undefined && text) toolInfo.output = text
    }
    const usageRaw = pick(src, ['usage']), convIdRaw = pick(o, ['conversation_id', 'conversationId']) ?? pick(src, ['conversation_id', 'conversationId'])
    return {
      kind: 'step', stepKey, stepKind, text,
      ...(delta !== undefined ? { fragment: true } : {}), ...(toolInfo !== undefined ? { tool: toolInfo } : {}),
      ...(typeof stateV === 'string' ? { state: stateV } : {}), ...(usageRaw && typeof usageRaw === 'object' ? { usage: parseUsage(usageRaw) } : {}),
      ...(typeof convIdRaw === 'string' && convIdRaw ? { conversationId: convIdRaw } : {}),
      ...(stepKind === 'text' && delta !== undefined ? {} : { raw: o }),
    }
  }
  if (evt === 'result' || evt === 'done' || evt === 'final') {
    const r = (o.result ?? o) as Record<string, unknown>, inner = r && typeof r === 'object' ? r : {}
    const cid = pick(inner, ['conversation_id', 'conversationId']), status = pick(inner, ['status'])
    const response = pick(inner, ['response', 'text', 'content']), error = pick(inner, ['error', 'error_message', 'errorMessage'])
    return {
      kind: 'result', conversationId: typeof cid === 'string' ? cid : '', ok: status === undefined ? !error : String(status).toUpperCase() !== 'ERROR',
      response: typeof response === 'string' ? response : '', ...(typeof error === 'string' ? { error } : {}), usage: parseUsage(inner.usage), raw: o,
    }
  }
  if (o.usage && typeof o.usage === 'object' && (o.status !== undefined || o.response !== undefined)) return classifyEvent({ event: 'result', result: o }, seq)
  if (o.step_type !== undefined || o.stepType !== undefined) return classifyEvent({ event: 'step_update', ...o }, seq)
  const bare = o.step_update ?? o.stepUpdate
  if (bare && typeof bare === 'object') return classifyEvent({ event: 'step_update', step_update: bare }, seq)
  return undefined
}

export interface ParserStats { lines: number; garbage: number; consecutiveGarbage: number; authUrl: string | undefined; sawAuthFailure: boolean; authFailureText: string | undefined; lastResultError: string | undefined }
export const MAX_STREAM_LINE_BYTES = 8 * 1024 * 1024

export class StreamJsonParser {
  private buffer = ''
  private seq = 0
  readonly stats: ParserStats = { lines: 0, garbage: 0, consecutiveGarbage: 0, authUrl: undefined, sawAuthFailure: false, authFailureText: undefined, lastResultError: undefined }
  readonly recentLines: string[] = []
  private readonly maxRecent = 2000

  feed(chunk: string): AgyEvent[] {
    this.buffer += chunk
    const out: AgyEvent[] = []
    if (this.buffer.indexOf('\n') >= 0) {
      const parts = this.buffer.split('\n')
      this.buffer = parts.pop() ?? ''
      for (const part of parts) { const ev = this.takeLine(part.replace(/\r$/, '')); if (ev) out.push(ev) }
    }
    if (this.buffer.length > MAX_STREAM_LINE_BYTES) {
      const dropped = this.buffer.length; this.buffer = ''; this.stats.garbage++; this.stats.consecutiveGarbage++
      out.push({ kind: 'garbage', line: `<dropped over-long line: ${dropped} bytes>` })
    }
    return out
  }

  flush(): AgyEvent[] {
    const rest = this.buffer; this.buffer = ''
    if (!rest.trim()) return []
    const ev = this.takeLine(rest)
    return ev ? [ev] : []
  }

  private recordAuthFailure(text: string): void {
    this.stats.sawAuthFailure = true
    const prev = this.stats.authFailureText ?? ''
    if (prev.length < 600) this.stats.authFailureText = (prev ? prev + ' ' : '') + text.trim().slice(0, 300)
  }

  private takeLine(line: string): AgyEvent | undefined {
    if (!line.trim()) return undefined
    this.stats.lines++; this.recentLines.push(line)
    if (this.recentLines.length > this.maxRecent) this.recentLines.splice(0, this.recentLines.length - this.maxRecent)
    let obj: unknown
    try { obj = JSON.parse(line) }
    catch {
      if (looksLikeAuthFailure(line)) this.recordAuthFailure(line)
      if (this.stats.authUrl === undefined) { const u = extractAuthUrl(line); if (u) this.stats.authUrl = u }
      this.stats.garbage++; this.stats.consecutiveGarbage++; return { kind: 'garbage', line }
    }
    const ev = classifyEvent(obj, this.seq++)
    if (!ev) { this.stats.garbage++; this.stats.consecutiveGarbage++; return { kind: 'garbage', line } }
    if (ev.kind === 'result') {
      this.stats.lastResultError = ev.error ?? undefined
      if (!ev.ok && ev.error && looksLikeAuthFailure(ev.error)) this.recordAuthFailure(ev.error)
    }
    this.stats.consecutiveGarbage = 0
    return ev
  }
}
