import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { readJsonCached, readTailDelta, statSafe } from '../../common/fast-io.ts'
import type { WakeNoticeItem } from './schedule-parse.ts'

export interface WatchedTaskLog {
  file: string; path: string; terminalReported: boolean
  offset?: number; size?: number; mtimeMs?: number; tail?: string
}
export interface BrainScanState {
  seenMessageKeys: Set<string>; knownTaskLogs: Map<string, WatchedTaskLog>
  knownSubagents: Map<string, string>; seenWakeKeys: Set<string>
}

export const TERMINAL_LOG_RE = /(?:The command exited with code \d+|Command exited with code \d+|\[exit code \d+\]|\[command timed out)/i
const TASK_SENDER_RE = /(?:^|\/)task-(\d+)$/
const TASK_LOG_URI_RE = /Log:\s*file:\/\/([^\s]+)/i
const TASK_RESULT_RE = /finished with (?:result|status):?\s*([^\n]{0,160})/i
const SERVER_STOP_NOTICE_RE = /stopped due to server restart/i
const WS_RE = /\s+/g

const rawContent = (o: unknown): string => o && typeof o === 'object' && typeof (o as { content?: unknown }).content === 'string' ? (o as { content: string }).content : ''
const flatText = (s: string): string => s.replace(WS_RE, ' ').trim()

function checkTaskLogTerminal(entry: WatchedTaskLog): RegExpExecArray | null {
  const st = statSafe(entry.path)
  if (!st?.isFile() || st.size === 0 || (entry.offset !== undefined && st.size === entry.size && st.mtimeMs === entry.mtimeMs)) return null
  const from = entry.offset === undefined ? Math.max(0, st.size - 8192) : (st.size < entry.offset ? 0 : entry.offset)
  const delta = readTailDelta(entry.path, from)
  if (!delta) return null
  const combined = (entry.offset !== undefined && st.size >= entry.offset ? (entry.tail ?? '') : '') + delta.text
  entry.offset = delta.offset; entry.size = delta.size; entry.mtimeMs = delta.mtimeMs
  entry.tail = combined.length <= 256 ? combined : combined.slice(-256)
  return delta.text ? TERMINAL_LOG_RE.exec(combined.length <= 4096 ? combined : combined.slice(-4096)) : null
}

function forEachMessageFile(brainDir: string, sorted: boolean, fn: (dir: string, file: string) => boolean | void): boolean {
  const msgBase = join(brainDir, '.system_generated', 'messages')
  for (const dir of [msgBase, join(msgBase, 'undelivered')]) {
    try {
      const files = readdirSync(dir).filter((f) => f.endsWith('.json'))
      if (sorted) files.sort()
      for (const file of files) if (fn(dir, file) === true) return true
    } catch { /* ignore */ }
  }
  return false
}

export function listSubagentStates(brainDir: string): Map<string, string> {
  const dir = join(brainDir, '.system_generated', 'subagents'), out = new Map<string, string>()
  try {
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.json')) continue
      const parsed = readJsonCached<{ conversationId?: unknown; state?: unknown } | null>(join(dir, file), null)
      if (!parsed || typeof parsed !== 'object') continue
      out.set(typeof parsed.conversationId === 'string' && parsed.conversationId ? parsed.conversationId : file.slice(0, -5), typeof parsed.state === 'string' ? parsed.state : '')
    }
  } catch { /* ignore */ }
  return out
}

export function taskIdFromMessage(rawObj: unknown): string | undefined {
  if (!rawObj || typeof rawObj !== 'object') return undefined
  const sender = (rawObj as { sender?: unknown }).sender
  const m = typeof sender === 'string' ? TASK_SENDER_RE.exec(sender.trim()) : null
  return m?.[1] ? `task-${m[1]}` : undefined
}

export function taskLogFromMessage(rawObj: unknown): string | undefined {
  const raw = TASK_LOG_URI_RE.exec(rawContent(rawObj))?.[1]
  if (!raw) return undefined
  try { return decodeURIComponent(raw) } catch { return raw }
}

export function summarizeWakeMessage(rawObj: unknown, fallbackName: string): { dedupKey: string; sender?: string; text: string } | null {
  if (!rawObj || typeof rawObj !== 'object') return null
  const obj = rawObj as { id?: unknown; sender?: unknown; content?: unknown; renderDetails?: { messageTitle?: unknown } | unknown }
  const id = typeof obj.id === 'string' ? obj.id.trim() : '', rawSender = typeof obj.sender === 'string' ? obj.sender.trim() : ''
  const details = obj.renderDetails && typeof obj.renderDetails === 'object' ? (obj.renderDetails as { messageTitle?: unknown }) : undefined
  const title = typeof details?.messageTitle === 'string' ? flatText(details.messageTitle).slice(0, 120) : ''
  const content = typeof obj.content === 'string' ? flatText(obj.content).slice(0, 240) : ''
  if (!title && !content) return null
  const text = title && content && !content.toLowerCase().includes(title.toLowerCase()) ? `${title} — ${content}` : (content || title)
  return { dedupKey: id || fallbackName, ...(rawSender ? { sender: rawSender } : {}), text }
}

export function baselineSessionBrain(st: BrainScanState, brainDir: string): boolean {
  forEachMessageFile(brainDir, false, (dir, file) => {
    st.seenMessageKeys.add(file.slice(0, -5))
    const parsed = readJsonCached<{ id?: unknown } | null>(join(dir, file), null)
    if (typeof parsed?.id === 'string' && parsed.id.trim()) st.seenMessageKeys.add(parsed.id.trim())
  })
  const tasksDir = join(brainDir, '.system_generated', 'tasks')
  try {
    for (const file of readdirSync(tasksDir)) {
      if (!file.endsWith('.log')) continue
      const entry: WatchedTaskLog = { file, path: join(tasksDir, file), terminalReported: false }
      entry.terminalReported = checkTaskLogTerminal(entry) !== null
      st.knownTaskLogs.set(file, entry)
    }
  } catch { /* ignore */ }
  st.knownSubagents.clear()
  let hasAlive = false
  for (const [id, state] of listSubagentStates(brainDir)) {
    st.knownSubagents.set(id, state)
    if (!state || state === 'SUBAGENT_STATE_ALIVE') hasAlive = true
  }
  return hasAlive
}

export function pollSessionBrainDir(
  st: BrainScanState, brainDir: string, onNotice: (item: WakeNoticeItem) => void, alreadyDelivered: readonly string[] = [],
): { stoppedByServer: boolean } {
  const delivered = new Set(alreadyDelivered.map(flatText).filter(Boolean))
  const stopped = forEachMessageFile(brainDir, true, (dir, file) => {
    const stem = file.slice(0, -5)
    if (st.seenMessageKeys.has(stem)) return
    st.seenMessageKeys.add(stem)
    const parsed = readJsonCached<unknown>(join(dir, file), null)
    const summary = parsed !== null ? summarizeWakeMessage(parsed, stem) : null
    if (!summary || st.seenMessageKeys.has(summary.dedupKey)) return
    st.seenMessageKeys.add(summary.dedupKey)
    if (SERVER_STOP_NOTICE_RE.test(summary.text)) return true
    if (delivered.has(flatText(summary.text))) return
    const finishedTask = taskIdFromMessage(parsed)
    if (finishedTask !== undefined) {
      const known = st.knownTaskLogs.get(`${finishedTask}.log`)
      if (known) known.terminalReported = true
      const wakeKey = `task-done:${finishedTask}`
      if (st.seenWakeKeys.has(wakeKey)) return
      st.seenWakeKeys.add(wakeKey)
      const result = TASK_RESULT_RE.exec(rawContent(parsed))?.[1]?.trim()
      const logPath = taskLogFromMessage(parsed) ?? known?.path
      onNotice({ kind: 'task-log', label: `Task ${finishedTask} finished`, detail: result || summary.text, sender: finishedTask, ...(logPath !== undefined ? { logPath } : {}) })
      return
    }
    const wakeKey = `msg:${summary.dedupKey}`
    if (st.seenWakeKeys.has(wakeKey)) return
    st.seenWakeKeys.add(wakeKey)
    const sender = summary.sender
    onNotice({ kind: 'message', label: sender ? `Message from ${sender.includes('/') ? sender.slice(sender.lastIndexOf('/') + 1) : sender}` : 'Background message', detail: summary.text, ...(sender ? { sender } : {}) })
  })
  if (stopped) return { stoppedByServer: true }

  const tasksDir = join(brainDir, '.system_generated', 'tasks')
  try {
    for (const file of readdirSync(tasksDir)) {
      if (!file.endsWith('.log')) continue
      const full = join(tasksDir, file)
      let entry = st.knownTaskLogs.get(file)
      if (!entry) { entry = { file, path: full, terminalReported: false }; st.knownTaskLogs.set(file, entry) }
      if (entry.terminalReported) continue
      const match = checkTaskLogTerminal(entry)
      if (!match) continue
      entry.terminalReported = true
      const taskId = file.slice(0, -4), wakeKey = `task-exit:${taskId}`
      if (!st.seenWakeKeys.has(wakeKey)) { st.seenWakeKeys.add(wakeKey); onNotice({ kind: 'task-log', label: `Task ${taskId} finished`, detail: match[0], sender: taskId, logPath: full }) }
    }
  } catch { /* ignore */ }

  for (const [subId, newState] of listSubagentStates(brainDir)) {
    const prev = st.knownSubagents.get(subId)
    st.knownSubagents.set(subId, newState)
    if ((!prev || prev === 'SUBAGENT_STATE_ALIVE') && newState && newState !== 'SUBAGENT_STATE_ALIVE') {
      const wakeKey = `sub-state:${subId}:${newState}`
      if (!st.seenWakeKeys.has(wakeKey)) { st.seenWakeKeys.add(wakeKey); onNotice({ kind: 'subagent', label: `Subagent ${subId}`, detail: `Subagent transitioned to ${newState}`, sender: subId }) }
    }
  }
  return { stoppedByServer: false }
}
