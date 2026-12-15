// Optional Rust N-API v3 accelerator (rust/agy-link-fast) with 100% parity pure-TS fallback.
// Set AGY_LINK_FORCE_JS=1 to force the pure-TS path for parity testing or benchmarking.
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface NdjsonFrameResult {
  lines: string[]
  remainder: string
  droppingOversized: boolean
  droppedCount: number
}

export interface AcpFastFrame {
  kind: 'server_request' | 'response' | 'session_update' | 'other'
  idNum?: number
  idStr?: string
  method?: string
  sessionId?: string
  updateKind?: string
  toolCallId?: string
  toolName?: string
  status?: string
  textChunk?: string
  hasBgHandoff: boolean
  taskId?: string
  hasError: boolean
  errorMessage?: string
}

export interface BgSignalScan {
  hasHandoff: boolean
  isTerminalLog: boolean
  isTaskFinished: boolean
  taskId?: string
}

export interface AcpStreamSummary {
  totalLines: number
  parsedFrames: number
  responseCount: number
  serverRequestCount: number
  textChunkCount: number
  thoughtChunkCount: number
  toolEventCount: number
  bgHandoffCount: number
  accumulatedText: string
  taskIds: string[]
}

export interface BgSignalBufferResult {
  flags: Buffer
  handoffCount: number
  terminalLogCount: number
  taskFinishedCount: number
  taskIdCount: number
}

interface NativeFastBinding {
  extractAcpStreamSummary(buf: Buffer): AcpStreamSummary
  compactToolAliasesBuffer(buf: Buffer, maxLen?: number): Buffer
  scanBackgroundSignalsBuffer(buf: Buffer): BgSignalBufferResult
  frameNdjsonChunk(remainder: string, chunk: string, maxLineBytes: number, droppingOversized: boolean): NdjsonFrameResult
  parseAcpNdjsonBatch(chunk: string): AcpFastFrame[]
  compactToolAlias(name: string, maxLen?: number): string
  compactToolAliasesBatch(names: string[], maxLen?: number): string[]
  hasBackgroundHandoffFast(text: string): boolean
  extractTaskIdFast(text: string): string | null
  isTerminalLogFast(text: string): boolean
  isTaskFinishedFast(text: string): boolean
  scanBackgroundSignals(texts: string[]): BgSignalScan[]
}

const NAME_ALIASES: ReadonlyArray<readonly [string, string]> = [
  ['mcp__github-mjyoke__', 'ghm_'],
  ['mcp__github__', 'gh_'],
]
const MCP_INVALID_RE = /[^a-zA-Z0-9_-]/g
const BACKGROUND_HANDOFF_RE = /running as a background task|background task with task id:/i
const BROAD_BG_HANDOFF_RE = /(?:(?:^|\n)\s*(?:command\s+)?(?:is\s+)?(?:still\s+)?(?:running|continues?(?:\s+running)?|moved|started)\s+(?:as a |in (?:the )?)?background(?:\s+task)?\b|\bbackground task\s*(?:\(|id\s*:|started)|\bcontinues?(?:\s+running)?\s+in (?:the )?background\b)/i
const EXIT_HEADER_RE = /^(?:The )?command exited with code \d+/im
const TERMINAL_LOG_FAST_RE = /(?:The command exited with code \d+|Command exited with code \d+|\[exit code \d+\]|\[command timed out)/i
const TASK_FINISHED_FAST_RE = /(?:finished with (?:result|status)|exited with code \d+|\[exit code \d+\])/i
const TASK_ID_FAST_RE = /\b(task-\d+)\b/i
const DEFAULT_TOOL_ALIAS_MAX_LEN = 44

let cachedNative: NativeFastBinding | null | undefined

function loadNativeBinding(): NativeFastBinding | null {
  if (cachedNative !== undefined) return cachedNative
  try {
    const here = dirname(fileURLToPath(import.meta.url))
    const candidates = [
      join(here, '..', '..', 'rust', 'agy-link-fast', 'agy-link-fast.node'),
      join(here, '..', 'rust', 'agy-link-fast', 'agy-link-fast.node'),
      join(process.cwd(), 'rust', 'agy-link-fast', 'agy-link-fast.node'),
    ]
    const found = candidates.find((p) => existsSync(p))
    if (!found) { cachedNative = null; return null }
    const req = createRequire(import.meta.url)
    cachedNative = req(found) as NativeFastBinding
    return cachedNative
  } catch {
    cachedNative = null
    return null
  }
}

export const isForceJsMode = (): boolean => process.env.AGY_LINK_FORCE_JS === '1'
export const isNativeFastActive = (): boolean => !isForceJsMode() && loadNativeBinding() !== null
function activeNative(): NativeFastBinding | null { return isForceJsMode() ? null : loadNativeBinding() }

function fnv1a32Hex(input: string): string {
  const bytes = Buffer.from(input, 'utf8')
  let hash = 0x811c9dc5
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]!
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export function frameNdjsonChunkJs(remainder: string, chunk: string, maxLineBytes: number, droppingOversized: boolean): NdjsonFrameResult {
  if (!chunk) return { lines: [], remainder, droppingOversized, droppedCount: 0 }
  let start = 0
  let dropping = droppingOversized
  if (dropping) {
    const nl = chunk.indexOf('\n')
    if (nl < 0) return { lines: [], remainder: '', droppingOversized: true, droppedCount: 0 }
    dropping = false
    start = nl + 1
    if (start >= chunk.length) return { lines: [], remainder: '', droppingOversized: false, droppedCount: 0 }
  }
  const piece = start === 0 ? chunk : chunk.slice(start)
  const buf = remainder === '' ? piece : remainder + piece
  const lines: string[] = []
  let pos = 0
  for (let nl = buf.indexOf('\n'); nl >= 0; pos = nl + 1, nl = buf.indexOf('\n', pos)) {
    const end = nl > pos && buf.charCodeAt(nl - 1) === 13 ? nl - 1 : nl
    const line = buf.slice(pos, end).trim()
    if (line) lines.push(line)
  }
  let rem = pos === 0 ? buf : (pos < buf.length ? buf.slice(pos) : '')
  let droppedCount = 0
  if (maxLineBytes > 0 && rem.length > maxLineBytes) {
    rem = ''
    dropping = true
    droppedCount = 1
  }
  return { lines, remainder: rem, droppingOversized: dropping, droppedCount }
}

export function frameNdjsonChunk(remainder: string, chunk: string, maxLineBytes: number, droppingOversized: boolean): NdjsonFrameResult {
  return frameNdjsonChunkJs(remainder, chunk, maxLineBytes, droppingOversized)
}

function extractTextFromContentJs(val: unknown): string | undefined {
  if (!val || typeof val !== 'object') return undefined
  if (!Array.isArray(val)) {
    const o = val as Record<string, unknown>
    return o.type === 'text' && typeof o.text === 'string' && o.text !== '' ? o.text : undefined
  }
  const parts: string[] = []
  for (const item of val) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    let s: unknown = typeof o.text === 'string' ? o.text : undefined
    if (s === undefined && o.content && typeof o.content === 'object') {
      const inner = o.content as Record<string, unknown>
      s = typeof inner.text === 'string'
        ? inner.text
        : (inner.content && typeof inner.content === 'object' && typeof (inner.content as Record<string, unknown>).text === 'string'
          ? (inner.content as Record<string, unknown>).text : undefined)
    }
    if (typeof s === 'string' && s !== '') parts.push(s)
  }
  return parts.length > 0 ? parts.join('\n') : undefined
}

function extractRawOutputJs(ro: unknown, content: unknown): string | undefined {
  if (typeof ro === 'string') return ro
  if (ro && typeof ro === 'object' && !Array.isArray(ro)) {
    const o = ro as Record<string, unknown>
    for (const k of ['output', 'text', 'result']) {
      const v = o[k]
      if (typeof v === 'string' && v !== '') return v
    }
  }
  return extractTextFromContentJs(content)
}

export function parseAcpNdjsonBatchJs(chunk: string): AcpFastFrame[] {
  const out: AcpFastFrame[] = []
  let pos = 0
  const processLine = (raw: string) => {
    const line = raw.trim()
    if (!line || line.charCodeAt(0) !== 123) return
    let msg: Record<string, unknown>
    try { msg = JSON.parse(line) as Record<string, unknown> } catch { return }
    const idNum = typeof msg.id === 'number' ? msg.id : undefined
    const idStr = typeof msg.id === 'string' ? msg.id : undefined
    const method = typeof msg.method === 'string' ? msg.method : undefined
    if ((idNum !== undefined || idStr !== undefined) && method !== undefined) {
      const params = msg.params && typeof msg.params === 'object' ? (msg.params as Record<string, unknown>) : null
      const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : undefined
      out.push({ kind: 'server_request', ...(idNum !== undefined ? { idNum } : {}), ...(idStr !== undefined ? { idStr } : {}), method, ...(sessionId !== undefined ? { sessionId } : {}), hasBgHandoff: false, hasError: false })
      return
    }
    if (idNum !== undefined) {
      const err = msg.error && typeof msg.error === 'object' ? (msg.error as { code?: unknown; message?: unknown }) : null
      const hasError = err !== null
      const errorMessage = hasError ? ((typeof err.message === 'string' && err.message) ? err.message : (typeof err.code === 'number' ? `ACP error ${err.code}` : undefined)) : undefined
      out.push({ kind: 'response', idNum, hasBgHandoff: false, hasError, ...(errorMessage !== undefined ? { errorMessage } : {}) })
      return
    }
    if (method === 'session/update' && msg.params && typeof msg.params === 'object') {
      const params = msg.params as { sessionId?: unknown; update?: unknown }
      if (typeof params.sessionId === 'string' && params.update && typeof params.update === 'object') {
        const upd = params.update as Record<string, unknown>
        const updateKind = typeof upd.sessionUpdate === 'string' ? upd.sessionUpdate : undefined
        const toolCallId = typeof upd.toolCallId === 'string' ? upd.toolCallId : undefined
        const toolName = (typeof upd.name === 'string' && upd.name) ? upd.name : ((typeof upd.title === 'string' && upd.title) ? upd.title : undefined)
        const status = typeof upd.status === 'string' ? upd.status.toLowerCase() : undefined
        let textChunk: string | undefined, hasBgHandoff = false, taskId: string | undefined
        if (updateKind === 'agent_message_chunk' || updateKind === 'agent_thought_chunk') {
          textChunk = extractTextFromContentJs(upd.content)
        } else if (updateKind === 'tool_call' || updateKind === 'tool_call_update') {
          textChunk = extractRawOutputJs(upd.rawOutput, upd.content)
          if (textChunk !== undefined) {
            hasBgHandoff = hasBackgroundHandoffJs(textChunk)
            taskId = extractTaskIdJs(textChunk)
          }
        }
        out.push({
          kind: 'session_update', method, sessionId: params.sessionId,
          ...(updateKind !== undefined ? { updateKind } : {}), ...(toolCallId !== undefined ? { toolCallId } : {}),
          ...(toolName !== undefined ? { toolName } : {}), ...(status !== undefined ? { status } : {}),
          ...(textChunk !== undefined ? { textChunk } : {}), hasBgHandoff, ...(taskId !== undefined ? { taskId } : {}), hasError: false,
        })
        return
      }
    }
    out.push({ kind: 'other', ...(idNum !== undefined ? { idNum } : {}), ...(idStr !== undefined ? { idStr } : {}), ...(method !== undefined ? { method } : {}), hasBgHandoff: false, hasError: false })
  }
  for (let nl = chunk.indexOf('\n'); nl >= 0; pos = nl + 1, nl = chunk.indexOf('\n', pos)) {
    const end = nl > pos && chunk.charCodeAt(nl - 1) === 13 ? nl - 1 : nl
    processLine(chunk.slice(pos, end))
  }
  if (pos < chunk.length) processLine(chunk.slice(pos))
  return out
}

export function parseAcpNdjsonBatch(chunk: string): AcpFastFrame[] {
  const native = activeNative()
  return native !== null ? native.parseAcpNdjsonBatch(chunk) : parseAcpNdjsonBatchJs(chunk)
}

export function compactToolAliasJs(name: string, maxLen = DEFAULT_TOOL_ALIAS_MAX_LEN): string {
  const limit = Math.max(10, Math.floor(maxLen))
  let aliased = name
  for (const [prefix, repl] of NAME_ALIASES) {
    if (name.startsWith(prefix)) { aliased = repl + name.slice(prefix.length); break }
  }
  const clean = aliased.replace(MCP_INVALID_RE, '_')
  if (clean.length <= limit) return clean
  const hex = fnv1a32Hex(name)
  const prefix = clean.slice(0, limit - 9).replace(/_+$/, '')
  return prefix ? `${prefix}_${hex}` : `t_${hex}`
}

export function compactToolAlias(name: string, maxLen = DEFAULT_TOOL_ALIAS_MAX_LEN): string {
  const native = activeNative()
  return native !== null ? native.compactToolAlias(name, maxLen) : compactToolAliasJs(name, maxLen)
}

export function compactToolAliasesBatchJs(names: readonly string[], maxLen = DEFAULT_TOOL_ALIAS_MAX_LEN): string[] {
  const limit = Math.max(10, Math.floor(maxLen))
  const used = new Set<string>()
  const out: string[] = []
  for (const name of names) {
    const base = compactToolAliasJs(name, limit)
    let cand = base
    for (let idx = 2; used.has(cand); idx++) {
      const suffix = `__${idx}`
      const keep = Math.max(0, limit - suffix.length)
      cand = base.slice(0, keep).replace(/_+$/, '') + suffix
    }
    used.add(cand)
    out.push(cand)
  }
  return out
}

export function compactToolAliasesBatch(names: readonly string[], maxLen = DEFAULT_TOOL_ALIAS_MAX_LEN): string[] {
  const native = activeNative()
  return native !== null ? native.compactToolAliasesBatch([...names], maxLen) : compactToolAliasesBatchJs(names, maxLen)
}

export const hasBackgroundHandoffJs = (out: string): boolean =>
  BACKGROUND_HANDOFF_RE.test(out) || (!EXIT_HEADER_RE.test(out) && BROAD_BG_HANDOFF_RE.test(out))

export function hasBackgroundHandoffFast(out: string): boolean {
  const native = activeNative()
  return native !== null ? native.hasBackgroundHandoffFast(out) : hasBackgroundHandoffJs(out)
}

export const extractTaskIdJs = (text: string): string | undefined => TASK_ID_FAST_RE.exec(text)?.[1]?.toLowerCase()

export function extractTaskIdFast(text: string): string | undefined {
  const native = activeNative()
  if (native !== null) return native.extractTaskIdFast(text) ?? undefined
  return extractTaskIdJs(text)
}

export const isTerminalLogJs = (text: string): boolean => TERMINAL_LOG_FAST_RE.test(text)
export function isTerminalLogFast(text: string): boolean {
  const native = activeNative()
  return native !== null ? native.isTerminalLogFast(text) : isTerminalLogJs(text)
}

export const isTaskFinishedJs = (text: string): boolean => TASK_FINISHED_FAST_RE.test(text)
export function isTaskFinishedFast(text: string): boolean {
  const native = activeNative()
  return native !== null ? native.isTaskFinishedFast(text) : isTaskFinishedJs(text)
}

export function scanBackgroundSignalsJs(texts: readonly string[]): BgSignalScan[] {
  return texts.map((t) => {
    const taskId = extractTaskIdJs(t)
    return {
      hasHandoff: hasBackgroundHandoffJs(t),
      isTerminalLog: isTerminalLogJs(t),
      isTaskFinished: isTaskFinishedJs(t),
      ...(taskId !== undefined ? { taskId } : {}),
    }
  })
}

export function scanBackgroundSignals(texts: readonly string[]): BgSignalScan[] {
  const native = activeNative()
  if (native !== null) {
    return native.scanBackgroundSignals([...texts]).map((s) => ({
      hasHandoff: s.hasHandoff,
      isTerminalLog: s.isTerminalLog,
      isTaskFinished: s.isTaskFinished,
      ...(s.taskId ? { taskId: s.taskId } : {}),
    }))
  }
  return scanBackgroundSignalsJs(texts)
}

export function extractAcpStreamSummaryJs(buf: Buffer): AcpStreamSummary {
  const text = buf.toString('utf8')
  let totalLines = 0, parsedFrames = 0, responseCount = 0, serverRequestCount = 0
  let textChunkCount = 0, thoughtChunkCount = 0, toolEventCount = 0, bgHandoffCount = 0
  const textParts: string[] = []
  const taskIds: string[] = []
  const seenTasks = new Set<string>()
  const handle = (raw: string) => {
    const line = raw.trim()
    if (!line) return
    totalLines++
    if (line.charCodeAt(0) !== 123) return
    let msg: Record<string, unknown>
    try { msg = JSON.parse(line) as Record<string, unknown> } catch { return }
    parsedFrames++
    const hasId = typeof msg.id === 'number' || typeof msg.id === 'string'
    const method = typeof msg.method === 'string' ? msg.method : undefined
    if (hasId && method !== undefined) { serverRequestCount++; return }
    if (typeof msg.id === 'number') { responseCount++; return }
    if (method === 'session/update' && msg.params && typeof msg.params === 'object') {
      const upd = (msg.params as { update?: unknown }).update
      if (upd && typeof upd === 'object') {
        const u = upd as Record<string, unknown>
        const kind = typeof u.sessionUpdate === 'string' ? u.sessionUpdate : ''
        if (kind === 'agent_message_chunk') {
          textChunkCount++
          const t = extractTextFromContentJs(u.content)
          if (t !== undefined) textParts.push(t)
        } else if (kind === 'agent_thought_chunk') {
          thoughtChunkCount++
        } else if (kind === 'tool_call' || kind === 'tool_call_update') {
          toolEventCount++
          const outText = extractRawOutputJs(u.rawOutput, u.content)
          if (outText !== undefined) {
            if (hasBackgroundHandoffJs(outText)) bgHandoffCount++
            const tid = extractTaskIdJs(outText)
            if (tid !== undefined && !seenTasks.has(tid)) { seenTasks.add(tid); taskIds.push(tid) }
          }
        }
      }
    }
  }
  let pos = 0
  for (let nl = text.indexOf('\n'); nl >= 0; pos = nl + 1, nl = text.indexOf('\n', pos)) {
    const end = nl > pos && text.charCodeAt(nl - 1) === 13 ? nl - 1 : nl
    handle(text.slice(pos, end))
  }
  if (pos < text.length) handle(text.slice(pos))
  return {
    totalLines, parsedFrames, responseCount, serverRequestCount,
    textChunkCount, thoughtChunkCount, toolEventCount, bgHandoffCount,
    accumulatedText: textParts.join(''), taskIds,
  }
}

export function extractAcpStreamSummary(buf: Buffer): AcpStreamSummary {
  const native = activeNative()
  return native !== null ? native.extractAcpStreamSummary(buf) : extractAcpStreamSummaryJs(buf)
}

export function compactToolAliasesBufferJs(buf: Buffer, maxLen = DEFAULT_TOOL_ALIAS_MAX_LEN): Buffer {
  if (buf.length === 0) return Buffer.alloc(0)
  const names = buf.toString('utf8').split(/\r?\n/)
  return Buffer.from(compactToolAliasesBatchJs(names, maxLen).join('\n'), 'utf8')
}

export function compactToolAliasesBuffer(buf: Buffer, maxLen = DEFAULT_TOOL_ALIAS_MAX_LEN): Buffer {
  const native = activeNative()
  return native !== null ? native.compactToolAliasesBuffer(buf, maxLen) : compactToolAliasesBufferJs(buf, maxLen)
}

export function scanBackgroundSignalsBufferJs(buf: Buffer): BgSignalBufferResult {
  if (buf.length === 0) return { flags: Buffer.alloc(0), handoffCount: 0, terminalLogCount: 0, taskFinishedCount: 0, taskIdCount: 0 }
  const parts = buf.toString('utf8').split('\0')
  const flags = Buffer.allocUnsafe(parts.length)
  let handoffCount = 0, terminalLogCount = 0, taskFinishedCount = 0, taskIdCount = 0
  for (let i = 0; i < parts.length; i++) {
    const s = parts[i]!
    let mask = 0
    if (hasBackgroundHandoffJs(s)) { mask |= 1; handoffCount++ }
    if (isTerminalLogJs(s)) { mask |= 2; terminalLogCount++ }
    if (isTaskFinishedJs(s)) { mask |= 4; taskFinishedCount++ }
    if (extractTaskIdJs(s) !== undefined) { mask |= 8; taskIdCount++ }
    flags[i] = mask
  }
  return { flags, handoffCount, terminalLogCount, taskFinishedCount, taskIdCount }
}

export function scanBackgroundSignalsBuffer(buf: Buffer): BgSignalBufferResult {
  const native = activeNative()
  return native !== null ? native.scanBackgroundSignalsBuffer(buf) : scanBackgroundSignalsBufferJs(buf)
}
