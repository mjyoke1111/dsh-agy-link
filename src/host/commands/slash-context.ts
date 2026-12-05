import type { CommandContext, CommandDeps } from './shared.ts'

export interface SessionEventLike { type?: string; data?: unknown }
export interface SessionLike {
  header?: { cwd?: string }; log?: readonly SessionEventLike[]; events?: readonly SessionEventLike[]
  snapshotEvents?: () => readonly SessionEventLike[]; ownEvents?: () => readonly SessionEventLike[]
}

const MAX_CONTEXT_CHARS = 16_000
const TOOL_KEYS = ['Path', 'TargetFile', 'File', 'AbsolutePath', 'SearchPath', 'DirectoryPath', 'CommandLine', 'Pattern', 'Query', 'Url', 'path', 'file', 'command', 'Prompt', 'prompt', 'Role', 'role']

function tryParseObj(raw: string): Record<string, unknown> | null {
  try { const o = JSON.parse(raw); return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : null } catch { return null }
}
const asRec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

function messageTextFromEvent(ev: SessionEventLike): string {
  const d = asRec(ev.data), msg = d.message && typeof d.message === 'object' ? asRec(d.message) : d, c = msg.content
  if (typeof c === 'string') return c.trim()
  if (Array.isArray(c)) {
    return c.flatMap((b) => (b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string' && (b as { text: string }).text.trim() ? [(b as { text: string }).text.trim()] : [])).join('\n')
  }
  return typeof d.text === 'string' ? d.text.trim() : ''
}

function summarizeToolTarget(args: unknown): string {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return ''
  const a = args as Record<string, unknown>
  for (const k of TOOL_KEYS) {
    const v = a[k]
    if (typeof v === 'string' && v.trim()) { const flat = v.trim().replace(/\s+/g, ' '); return flat.length > 90 ? flat.slice(0, 90) + '…' : flat }
  }
  return ''
}

function formatToolCallEvent(ev: SessionEventLike): string {
  const d = asRec(ev.data)
  const t = d.tool && typeof d.tool === 'object' ? asRec(d.tool) : d.call && typeof d.call === 'object' ? asRec(d.call) : d
  let name = typeof t.toolName === 'string' ? t.toolName : typeof t.name === 'string' ? t.name : ''
  const rawArgs = t.arguments ?? t.args ?? t.argsRaw
  let args: unknown = typeof rawArgs === 'string' ? (tryParseObj(rawArgs) ?? rawArgs) : rawArgs
  if (name === 'agy_tool' && args && typeof args === 'object' && !Array.isArray(args)) {
    const inner = args as Record<string, unknown>
    name = (typeof inner.tool === 'string' && inner.tool) || (typeof inner.toolName === 'string' && inner.toolName) || (typeof inner.name === 'string' && inner.name) || name
    const uw = inner.input !== undefined ? inner.input : inner.args
    if (uw !== undefined) args = typeof uw === 'string' ? (tryParseObj(uw) ?? uw) : uw
  }
  if (!name) return ''
  const target = summarizeToolTarget(args)
  return target ? `Tool: ${name}(${target})` : `Tool: ${name}`
}

export function extractRecentHistory(session: SessionLike | undefined): string {
  const events = session?.snapshotEvents?.() ?? session?.ownEvents?.() ?? session?.log ?? session?.events
  if (!Array.isArray(events) || !events.length) return ''
  let goalLine = ''
  const lines: string[] = [], toolLines: string[] = []
  for (const ev of events) {
    if (!ev) continue
    if (ev.type === 'goal/change' && ev.data && typeof ev.data === 'object') {
      const d = ev.data as { operation?: string; goal?: { objective?: string; phase?: string }; roundsStarted?: number }
      if (d.operation === 'clear') goalLine = ''
      else if (d.goal?.objective) goalLine = `Active Goal (${d.goal.phase || 'active'}${typeof d.roundsStarted === 'number' ? `, round ${d.roundsStarted}` : ''}): ${d.goal.objective}`
    } else if (ev.type === 'tool/call') {
      const fmt = formatToolCallEvent(ev)
      if (fmt) { toolLines.push(fmt); if (toolLines.length > 15) toolLines.shift() }
    } else if (ev.type === 'user/message' || ev.type === 'assistant/message') {
      const text = messageTextFromEvent(ev)
      if (!text || text.startsWith('<system-reminder>') || text.startsWith('Time sampled while preparing')) continue
      lines.push(`${ev.type === 'user/message' ? 'User' : 'Assistant'}: ${text.length > 2_000 ? text.slice(0, 2_000) + '…' : text}`)
    }
  }
  if (toolLines.length) lines.push(`Recent Tools (${toolLines.length}):\n` + toolLines.join('\n'))
  const budget = goalLine ? MAX_CONTEXT_CHARS - goalLine.length - 2 : MAX_CONTEXT_CHARS
  let acc = ''
  for (let i = lines.length - 1; i >= 0; i--) {
    const next = lines[i]! + (acc ? '\n\n' + acc : '')
    if (next.length > budget) break
    acc = next
  }
  return goalLine ? (acc ? `${goalLine}\n\n${acc}` : goalLine) : acc
}

export function extractLiveRunProgress(deps: CommandDeps, sessionId?: string): string {
  const run = sessionId ? deps.activeRun?.(sessionId) : undefined
  if (!run || run.isSettled || !run.length) return ''
  const items: string[] = []
  let textTail = ''
  for (let i = Math.max(0, run.length - 80); i < run.length; i++) {
    const ev = run.eventAt(i)
    if (!ev || ev.kind !== 'step') continue
    if (ev.stepKind === 'tool' && ev.tool) {
      const target = summarizeToolTarget(ev.tool.args)
      items.push(`- ${ev.tool.name}${target ? `(${target})` : ''}${ev.state ? ` [${ev.state}]` : ''}${ev.tool.error ? ` error=${ev.tool.error.slice(0, 120)}` : ''}`)
    } else if (ev.stepKind === 'subagent' && ev.text.trim()) items.push(`- [subagent] ${ev.text.trim().slice(0, 200)}`)
    else if (ev.stepKind === 'text' && ev.text) textTail = (textTail + ev.text).slice(-600)
  }
  const parts: string[] = []
  if (run.conversationId) parts.push(`Live agy conversation: ${run.conversationId}`)
  const recent = items.slice(-20)
  if (recent.length) parts.push('Recent in-flight steps:\n' + recent.join('\n'))
  if (textTail.trim()) parts.push('Latest partial output:\n' + textTail.trim())
  const joined = parts.join('\n\n')
  return joined.length > 3_500 ? joined.slice(-3_500) : joined
}

function lookupSession(deps: CommandDeps, ctx: CommandContext): { sessionId?: string; session?: SessionLike } {
  const sessionId = ctx.invocation?.agent?.id ? String(ctx.invocation.agent.id) : undefined
  const session = (ctx.invocation?.agent?.session as SessionLike | undefined) ?? (sessionId ? (deps.sessions?.()?.get(sessionId) as SessionLike | undefined) : undefined)
  return { sessionId, session }
}

export function resolveSessionWorkspace(deps: CommandDeps, ctx: CommandContext): string | undefined {
  const cfgRoot = deps.cfg().workspaceRoot.trim()
  if (cfgRoot) return cfgRoot
  const cwd = lookupSession(deps, ctx).session?.header?.cwd
  return typeof cwd === 'string' && cwd.trim() ? cwd.trim() : undefined
}

export function resolveSessionContext(deps: CommandDeps, ctx: CommandContext): { sessionId?: string; session?: SessionLike; workspaceRoot: string; historyText: string } {
  const { sessionId, session } = lookupSession(deps, ctx)
  return { sessionId, session, workspaceRoot: resolveSessionWorkspace(deps, ctx) || process.cwd(), historyText: extractRecentHistory(session) }
}

function extractLastJsonObject(text: string): Record<string, unknown> | null {
  let found: Record<string, unknown> | null = null
  for (let i = 0; i < text.length; ) {
    if (text[i] !== '{') { i++; continue }
    let depth = 0, inStr = false, esc = false, closed = false, j = i
    for (; j < text.length; j++) {
      const ch = text[j]!
      if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue }
      if (ch === '"') inStr = true
      else if (ch === '{') depth++
      else if (ch === '}' && --depth === 0) { closed = true; const p = tryParseObj(text.slice(i, j + 1)); if (p) found = p; break }
    }
    i = closed ? j + 1 : i + 1
  }
  return found
}

export function parseJsonPayload(raw: string): Record<string, unknown> | null {
  const t = raw.trim(), direct = tryParseObj(t)
  if (direct) return direct
  const fences = [...t.matchAll(/```json\s*([\s\S]*?)```/gi)]
  for (let k = fences.length - 1; k >= 0; k--) { const p = tryParseObj((fences[k]?.[1] ?? '').trim()); if (p) return p }
  const embedded = extractLastJsonObject(t)
  if (embedded) return embedded
  const bare = t.match(/```\s*(\{[\s\S]*?\})\s*```/)
  return bare?.[1] ? tryParseObj(bare[1].trim()) : null
}
