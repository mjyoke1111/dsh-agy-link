import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { readJsonCached, readTailDelta, statSafe } from '../../common/fast-io.ts'
import type { AgyEvent } from '../../common/types/events.ts'
import type { SubagentSnapshotItem } from './live.ts'

const MAX_READ_BYTES = 128 * 1024, MAX_LINES = 20, MAX_LINE_CHARS = 220, MAX_MSG_CHARS = 240
const TASK_DONE_RE = /\b(completed|finished|exited|done|succeeded|failed|crashed|cancelled|canceled|stopped|terminated|killed)\b|已完成|已结束|已退出|已中止|已取消|执行失败/i
const BG_LOG_RE = /^\[(?:Background task|后台任务) · ([^\]]+)\]\s*(.*)$/s
const SKIP_LINE_RE = /^… (?:skipped (\d+) intermediate lines?|跳过 (\d+) 行中间输出)/
const WS_RE = /\s+/g

interface TrackedTaskLog {
  taskId: string; filePath: string; offset: number; mtimeMs: number; size: number
  seq: number; sawActivity: boolean; completed: boolean; startedAt: number; lastAt: number; lastLine: string
}
export interface ActiveTaskLogSummary { taskId: string; lastLine: string; startedAt: number; lastAt: number }
export interface BackgroundActivityEvent { stepKey: string; text: string; raw: unknown }
export interface BackgroundLogChunk { taskId: string; lines: string[]; skipped: number }

const clipLine = (text: string, max: number): string => {
  const s = text.replace(/\r/g, '').replace(WS_RE, ' ').trim()
  return s.length <= max ? s : s.slice(0, Math.max(0, max - 1)) + '…'
}
export const formatTaskLogLine = (taskId: string, line: string): string => `[Background task · ${taskId}] ${clipLine(line, MAX_LINE_CHARS)}`

export function backgroundLogOf(ev: { kind?: string; stepKind?: string; text?: string; raw?: unknown }): BackgroundLogChunk | null {
  if ((ev.kind !== undefined && ev.kind !== 'step') || (ev.stepKind !== undefined && ev.stepKind !== 'subagent')) return null
  if (ev.raw && typeof ev.raw === 'object') {
    const o = ev.raw as { kind?: unknown; taskId?: unknown; line?: unknown; skipped?: unknown }
    if (o.kind === 'task-log') {
      const line = typeof o.line === 'string' ? o.line : ''
      return { taskId: typeof o.taskId === 'string' ? o.taskId : '', lines: line ? [clipLine(line, MAX_LINE_CHARS)] : [], skipped: typeof o.skipped === 'number' && Number.isFinite(o.skipped) ? o.skipped : 0 }
    }
  }
  const m = BG_LOG_RE.exec(typeof ev.text === 'string' ? ev.text : '')
  if (!m) return null
  const taskId = m[1] ?? '', body = m[2] ?? '', skip = SKIP_LINE_RE.exec(body)
  if (skip) return { taskId, lines: [], skipped: Number(skip[1] ?? skip[2]) }
  const oneLine = body.split('\n')[0] ?? ''
  return oneLine.trim() === '' ? null : { taskId, lines: [clipLine(oneLine, MAX_LINE_CHARS)], skipped: 0 }
}

export function summarizeMessageJson(rawObj: unknown, fallbackName = 'message'): { dedupKey: string; text: string } | null {
  if (!rawObj || typeof rawObj !== 'object') return null
  const obj = rawObj as { id?: unknown; sender?: unknown; content?: unknown; renderDetails?: { messageTitle?: unknown } | unknown }
  const id = typeof obj.id === 'string' ? obj.id.trim() : ''
  const rawSender = typeof obj.sender === 'string' ? obj.sender.trim() : ''
  const senderLabel = rawSender.includes('/') ? rawSender.slice(rawSender.lastIndexOf('/') + 1) : (rawSender || 'system')
  const details = obj.renderDetails && typeof obj.renderDetails === 'object' ? (obj.renderDetails as { messageTitle?: unknown }) : undefined
  const title = typeof details?.messageTitle === 'string' ? clipLine(details.messageTitle, 120) : ''
  const content = typeof obj.content === 'string' ? clipLine(obj.content, MAX_MSG_CHARS) : ''
  if (!title && !content) return null
  const body = title && content && !content.toLowerCase().includes(title.toLowerCase()) ? `${title} — ${content}` : (content || title)
  return { dedupKey: id || fallbackName, text: `[Background notice · ${senderLabel}] ${body}` }
}

function listFilesSafe(dir: string, suffix: string): string[] {
  try { return readdirSync(dir).filter((f) => f.endsWith(suffix)).sort() } catch { return [] }
}

export class TaskActivityTracker {
  private readonly logs = new Map<string, TrackedTaskLog>()
  private readonly seenMessageFiles = new Set<string>()
  private readonly seenMessageIds = new Set<string>()
  private readonly log?: (msg: string) => void

  constructor(log?: (msg: string) => void) { this.log = log }
  reset(): void { this.logs.clear(); this.seenMessageFiles.clear(); this.seenMessageIds.clear() }
  baseline(brainDir: string): void { this.scanTaskLogs(brainDir, true, () => {}); this.scanMessages(brainDir, true, () => {}) }
  poll(brainDir: string, emit: (ev: BackgroundActivityEvent) => void): void {
    try { this.scanTaskLogs(brainDir, false, emit); this.scanMessages(brainDir, false, emit) }
    catch (err) { this.log?.(`[task-activity] poll: ${err instanceof Error ? err.message : String(err)}`) }
  }

  private scanTaskLogs(brainDir: string, baselineOnly: boolean, emit: (ev: BackgroundActivityEvent) => void): void {
    const tasksDir = join(brainDir, '.system_generated', 'tasks')
    for (const file of listFilesSafe(tasksDir, '.log')) {
      const fullPath = join(tasksDir, file)
      let tracked = this.logs.get(file)
      if (!tracked) {
        const st = baselineOnly ? statSafe(fullPath) : null, now = Date.now(), ok = Boolean(st?.isFile())
        tracked = {
          taskId: file.slice(0, -4), filePath: fullPath, offset: ok ? st!.size : 0, mtimeMs: ok ? st!.mtimeMs : 0, size: ok ? st!.size : 0,
          seq: 0, sawActivity: !baselineOnly, completed: baselineOnly, startedAt: now, lastAt: now, lastLine: '',
        }
        this.logs.set(file, tracked)
      }
      if (!baselineOnly) this.pollSingleTaskLog(tracked, emit)
    }
  }

  markAllStopped(now = Date.now()): void { for (const t of this.logs.values()) if (!t.completed) { t.completed = true; t.lastAt = now } }

  activeTasks(now: number, liveWindowMs: number): ActiveTaskLogSummary[] {
    return [...this.logs.values()]
      .filter((t) => t.sawActivity && !t.completed && now - t.lastAt <= liveWindowMs)
      .map((t) => ({ taskId: t.taskId, lastLine: t.lastLine, startedAt: t.startedAt, lastAt: t.lastAt }))
  }

  snapshotItems(now: number, liveWindowMs: number): SubagentSnapshotItem[] {
    const items: SubagentSnapshotItem[] = []
    for (const t of this.logs.values()) {
      if (!t.sawActivity) continue
      const running = !t.completed && now - t.lastAt <= liveWindowMs
      items.push({ conversationId: `task:${t.taskId}`, role: t.taskId, typeName: 'Background Task', state: running ? 'RUNNING' : 'COMPLETED', running, lastAction: t.lastLine || 'Background task running…', startedAt: t.startedAt, lastAt: t.lastAt })
    }
    return items
  }

  private pollSingleTaskLog(t: TrackedTaskLog, emit: (ev: BackgroundActivityEvent) => void): void {
    const st = statSafe(t.filePath)
    if (!st?.isFile() || (st.size === t.size && st.mtimeMs === t.mtimeMs)) return
    if (st.size < t.offset) t.offset = 0
    if (st.size === t.offset) { t.mtimeMs = st.mtimeMs; t.size = st.size; return }
    const capped = st.size - t.offset > MAX_READ_BYTES
    const from = capped ? st.size - MAX_READ_BYTES : t.offset
    const delta = readTailDelta(t.filePath, from)
    if (!delta) return
    t.mtimeMs = delta.mtimeMs; t.size = delta.size
    const lastNl = delta.text.lastIndexOf('\n')
    if (lastNl < 0) { if (capped) t.offset = delta.offset; return }
    const complete = delta.text.slice(0, lastNl + 1)
    t.offset = capped ? delta.offset : from + Buffer.byteLength(complete, 'utf8')
    const now = Date.now()
    if (!t.sawActivity) t.startedAt = now
    t.sawActivity = true; t.completed = false; t.lastAt = now

    const lines: string[] = []
    let start = capped ? complete.indexOf('\n') + 1 : 0
    for (let nl = complete.indexOf('\n', start); nl >= 0; start = nl + 1, nl = complete.indexOf('\n', start)) {
      const line = complete.slice(start, nl).trim()
      if (line) lines.push(line)
    }
    if (lines.length === 0) return
    t.lastLine = clipLine(lines[lines.length - 1]!, MAX_LINE_CHARS)
    const skipped = Math.max(0, lines.length - MAX_LINES)
    if (skipped > 0) {
      emit({ stepKey: `task-log-${t.taskId}-${++t.seq}`, text: `[Background task · ${t.taskId}] … skipped ${skipped} intermediate ${skipped === 1 ? 'line' : 'lines'}, showing latest logs\n`, raw: { kind: 'task-log', taskId: t.taskId, skipped } })
    }
    for (const line of skipped > 0 ? lines.slice(-MAX_LINES) : lines) {
      emit({ stepKey: `task-log-${t.taskId}-${++t.seq}`, text: `${formatTaskLogLine(t.taskId, line)}\n`, raw: { kind: 'task-log', taskId: t.taskId, line } })
    }
  }

  private scanMessages(brainDir: string, baselineOnly: boolean, emit: (ev: BackgroundActivityEvent) => void): void {
    const baseDir = join(brainDir, '.system_generated', 'messages')
    for (const [tag, dirPath] of [['delivered', baseDir], ['undelivered', join(baseDir, 'undelivered')]] as const) {
      for (const file of listFilesSafe(dirPath, '.json')) {
        const fileKey = `${tag}:${file}`
        if (this.seenMessageFiles.has(fileKey)) continue
        this.seenMessageFiles.add(fileKey)
        const parsed = readJsonCached<unknown>(join(dirPath, file), null)
        const summary = parsed !== null ? summarizeMessageJson(parsed, file.slice(0, -5)) : null
        if (!summary || this.seenMessageIds.has(summary.dedupKey)) continue
        this.seenMessageIds.add(summary.dedupKey)
        if (baselineOnly) continue
        if (TASK_DONE_RE.test(summary.text)) {
          const doneAt = Date.now()
          for (const t of this.logs.values()) if (summary.text.includes(t.taskId)) { t.completed = true; t.lastAt = doneAt; t.lastLine = clipLine(summary.text, MAX_LINE_CHARS) }
        }
        emit({ stepKey: `task-msg-${summary.dedupKey}`, text: `${summary.text}\n`, raw: parsed })
      }
    }
  }
}

export const appendConversationEvent = (target: { append(ev: AgyEvent): void }, ev: AgyEvent): void => { if (backgroundLogOf(ev) === null) target.append(ev) }
