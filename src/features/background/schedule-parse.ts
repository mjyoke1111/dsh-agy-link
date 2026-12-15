import type { Message } from '@deepseek-ai/dsh-llm'
import { isAgyLinkNoticeSource } from '../../common/agy-link-source.ts'
import { extractTaskIdFast, hasBackgroundHandoffFast, isTaskFinishedFast } from '../../common/native-fast.ts'
import type { ReadableRecordingLike } from '../../common/background-types.ts'
import type { AgyEvent } from '../../common/types.ts'
import { pick, unwrapMcpTool } from '../../provider/mirror/args.ts'

const BACKGROUND_TOOL_NAMES = new Set(['run_command', 'bash', 'execute_command', 'ops_bash', 'sh', 'shell', 'invoke_subagent', 'run_workflow', 'swarm'])
const ACP_LIVE_STATUSES = new Set(['pending', 'in_progress', 'running', 'active'])
const TERMINAL_STATES = new Set(['done', 'error', 'canceled', 'cancelled'])
const FAILED_STATES = new Set(['error', 'failed', 'canceled', 'cancelled'])
const TASK_ID_RE = /\b(task-\d+)\b/i
const WS_RE = /\s+/g

export interface PendingScheduleSignal { readonly stepKey: string; readonly delayMs: number; readonly durationSeconds: number; readonly prompt: string; readonly timerCondition: string; readonly cronExpression?: string }
export interface PendingBackgroundToolSignal { readonly stepKey: string; readonly toolName: string; readonly taskId?: string; readonly summary: string; readonly detached?: boolean }
export interface PendingCronScheduleSignal { readonly stepKey: string; readonly cronExpression: string; readonly prompt: string; readonly isDaemon: boolean; readonly taskId?: string }
export interface ExtractedBackgroundSignals {
  readonly schedules: readonly PendingScheduleSignal[]; readonly backgroundTools: readonly PendingBackgroundToolSignal[]
  readonly recurringCrons: readonly PendingCronScheduleSignal[]; readonly killedTaskIds: readonly string[]; readonly ignoredRecurringCron: boolean
}
export interface WakeNoticeItem { readonly kind: 'schedule' | 'task-log' | 'message' | 'subagent' | 'acp'; readonly label: string; readonly detail: string; readonly sender?: string; readonly logPath?: string }

function numArg(input: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const k of keys) {
    const raw = input[k]
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw
    if (typeof raw === 'string' && raw.trim()) { const n = Number(raw.trim()); if (Number.isFinite(n)) return n }
  }
  return undefined
}
const boolArg = (input: Record<string, unknown>, ...keys: string[]): boolean =>
  keys.some((k) => input[k] === true || (typeof input[k] === 'string' && (input[k] as string).trim().toLowerCase() === 'true'))
const clipText = (text: string, max: number): string => {
  const flat = text.replace(/\r/g, '').replace(WS_RE, ' ').trim()
  return flat.length <= max ? flat : flat.slice(0, Math.max(0, max - 1)) + '…'
}
const stepText = (ev: Extract<AgyEvent, { kind: 'step' }>): string => (typeof ev.tool?.output === 'string' ? ev.tool.output : ev.text)
const isStillLive = (state?: string, rawStatus?: string): boolean => {
  const m = (state ?? '').toLowerCase()
  return !TERMINAL_STATES.has(m) && (ACP_LIVE_STATUSES.has(m) || ACP_LIVE_STATUSES.has((rawStatus ?? '').toLowerCase()))
}
const isFailedState = (state?: string, rawStatus?: string): boolean => FAILED_STATES.has((state ?? '').toLowerCase()) || FAILED_STATES.has((rawStatus ?? '').toLowerCase())
const normalizeTaskToken = (raw: string): string => extractTaskIdFast(raw) ?? raw.trim().toLowerCase()
export const hasBackgroundHandoffText = (out: string): boolean => hasBackgroundHandoffFast(out)
const isDetachedBg = (name: string, input: Record<string, unknown>, out: string): boolean =>
  hasBackgroundHandoffText(out)
  || (typeof input.bgTaskId === 'string' && input.bgTaskId.trim() !== '')
  || (BACKGROUND_TOOL_NAMES.has(name) && boolArg(input, 'IsDaemon', 'is_daemon', 'run_in_background', 'background'))

function hasBgHint(input: Record<string, unknown>, ev: Extract<AgyEvent, { kind: 'step' }>): boolean {
  if (typeof input.bgTaskId === 'string' || boolArg(input, 'IsDaemon', 'is_daemon', 'run_in_background', 'background')) return true
  const text = stepText(ev)
  if (hasBackgroundHandoffText(text) || extractTaskIdFast(text) !== undefined) return true
  try { return TASK_ID_RE.test(JSON.stringify(input)) } catch { return false }
}

export const isBackgroundWakeupNotice = (msg: Message | undefined): boolean =>
  Boolean(msg && msg.role === 'user' && isAgyLinkNoticeSource((msg as unknown as { source?: { kind?: unknown; form?: unknown } }).source))

export function extractAttemptBackgroundSignals(rec: ReadableRecordingLike, now = Date.now()): ExtractedBackgroundSignals {
  const schedules: PendingScheduleSignal[] = [], backgroundTools: PendingBackgroundToolSignal[] = [], recurringCrons: PendingCronScheduleSignal[] = []
  const killedAt = new Map<string, number>(), scheduleCandidates: Array<{ index: number; ts: number; item: PendingScheduleSignal }> = []
  const cronCandidates = new Map<string, { index: number; item: PendingCronScheduleSignal }>()
  const toolCalls = new Map<string, { index: number; toolName: string; name: string; input: Record<string, unknown>; event: Extract<AgyEvent, { kind: 'step' }> }>()
  let ignoredRecurringCron = false

  for (let i = 0; i < rec.length; i++) {
    const ev = rec.eventAt(i)
    if (!ev || ev.kind !== 'step' || ev.stepKind !== 'tool' || !ev.tool) continue
    const unwrapped = unwrapMcpTool(ev.tool.name, ev.tool.args), name = unwrapped.tool.toLowerCase(), input = unwrapped.input
    if (name === 'manage_task') {
      const taskId = pick(input, 'TaskId', 'task_id')
      if ((pick(input, 'Action', 'action') ?? '').toLowerCase() === 'kill' && taskId && !isFailedState(ev.state, ev.rawStatus)) killedAt.set(normalizeTaskToken(taskId), i)
      continue
    }
    if (name === 'schedule') {
      const cron = pick(input, 'CronExpression', 'cron_expression'), duration = numArg(input, 'DurationSeconds', 'duration_seconds')
      const prompt = pick(input, 'Prompt', 'prompt') ?? 'Check scheduled task progress and continue.'
      const cond = pick(input, 'TimerCondition', 'timer_condition') ?? 'never', taskMatch = TASK_ID_RE.exec(stepText(ev))
      if (cron && (!duration || duration <= 0)) {
        ignoredRecurringCron = true
        if (isFailedState(ev.state, ev.rawStatus)) cronCandidates.delete(ev.stepKey)
        else {
          const prev = cronCandidates.get(ev.stepKey), taskId = taskMatch?.[1] ?? prev?.item.taskId
          cronCandidates.set(ev.stepKey, { index: prev?.index ?? i, item: { stepKey: ev.stepKey, cronExpression: cron, prompt: clipText(prompt, 500), isDaemon: boolArg(input, 'IsDaemon', 'is_daemon'), ...(taskId ? { taskId } : {}) } })
        }
        continue
      }
      if (isFailedState(ev.state, ev.rawStatus)) {
        for (let k = scheduleCandidates.length - 1; k >= 0; k--) if (scheduleCandidates[k]?.item.stepKey === ev.stepKey) scheduleCandidates.splice(k, 1)
      } else if (duration !== undefined && duration > 0) {
        const entry = { index: i, ts: rec.eventTimestampAt?.(i) ?? now, item: { stepKey: ev.stepKey, delayMs: Math.max(500, Math.round(duration * 1000)), durationSeconds: duration, prompt: clipText(prompt, 500), timerCondition: cond, ...(cron ? { cronExpression: cron } : {}) } }
        const idx = scheduleCandidates.findIndex((c) => c.item.stepKey === ev.stepKey)
        if (idx >= 0) scheduleCandidates[idx] = entry; else scheduleCandidates.push(entry)
      }
      continue
    }
    if (BACKGROUND_TOOL_NAMES.has(name) || hasBgHint(input, ev)) {
      const prev = toolCalls.get(ev.stepKey)
      toolCalls.set(ev.stepKey, { index: prev?.index ?? i, toolName: unwrapped.tool, name, input, event: ev })
    }
  }

  const finishedInTurn = (taskId: string, afterIndex: number): boolean => {
    const token = normalizeTaskToken(taskId), killIdx = killedAt.get(token)
    if (killIdx !== undefined && killIdx > afterIndex) return true
    for (let j = afterIndex + 1; j < rec.length; j++) {
      const later = rec.eventAt(j)
      if (!later || later.kind !== 'step') continue
      const text = stepText(later)
      if (text && text.toLowerCase().includes(token) && isTaskFinishedFast(text)) return true
    }
    return false
  }

  for (const c of cronCandidates.values()) if (!c.item.taskId || !finishedInTurn(c.item.taskId, c.index)) recurringCrons.push(c.item)
  for (const call of toolCalls.values()) {
    if (isFailedState(call.event.state, call.event.rawStatus)) continue
    const output = stepText(call.event), stillLive = isStillLive(call.event.state, call.event.rawStatus), detached = !stillLive && isDetachedBg(call.name, call.input, output)
    if (!stillLive && !detached) continue
    const taskId = extractTaskIdFast(output) ?? (TASK_ID_RE.exec(JSON.stringify(call.input))?.[1]?.toLowerCase()) ?? (typeof call.input.bgTaskId === 'string' ? call.input.bgTaskId : undefined)
    if ((!BACKGROUND_TOOL_NAMES.has(call.name) && !taskId && !detached) || (taskId && finishedInTurn(taskId, call.index))) continue
    const cmd = pick(call.input, 'CommandLine', 'command_line', 'command', 'cmd', 'Role', 'role', 'Description', 'description')
    backgroundTools.push({ stepKey: call.event.stepKey, toolName: call.toolName, ...(taskId ? { taskId } : {}), ...(detached ? { detached: true } : {}), summary: cmd ? clipText(cmd, 120) : (taskId ?? call.toolName) })
  }
  for (const cand of scheduleCandidates) {
    const elapsed = Math.max(0, now - cand.ts)
    let sawLater = false
    for (let j = cand.index + 1; j < rec.length; j++) {
      const later = rec.eventAt(j)
      if (!later || later.kind !== 'step') continue
      if ((later.stepKind === 'tool' && later.tool?.name.toLowerCase() !== 'schedule') || (later.stepKind === 'subagent' && (later.text.includes('[Background notice') || later.text.includes('[后台通知')) && later.text.toLowerCase().includes(cand.item.stepKey.toLowerCase()))) { sawLater = true; break }
    }
    if (!sawLater || elapsed < cand.item.delayMs) schedules.push({ ...cand.item, delayMs: Math.max(500, cand.item.delayMs - elapsed) })
  }
  return { schedules, backgroundTools, recurringCrons, killedTaskIds: Array.from(killedAt.keys()), ignoredRecurringCron }
}

export function matchesTimerCondition(condition: string, sender: string | undefined): boolean {
  const cond = condition.trim().toLowerCase()
  if (!cond || cond === 'never') return false
  if (cond === 'any') return true
  if (!sender) return false
  const norm = sender.trim().toLowerCase()
  return norm === cond || norm.endsWith('/' + cond) || norm.includes(cond)
}

export function buildWakeupMessageText(items: readonly WakeNoticeItem[]): { summary: string; text: string } {
  const first = items[0]
  const summary = items.length === 1 && first ? clipText(`${first.label}: ${first.detail}`, 115) : clipText(`${items.length} background task updates (${first?.label ?? 'agy'})`, 115)
  const lines = ['[Background Task Wakeup · dsh-agy-link]', 'One or more background activities or scheduled timers for this Antigravity session triggered after the previous turn ended:', '']
  for (const item of items) { lines.push(`- [${item.kind}] ${item.label}: ${item.detail}`); if (item.logPath) lines.push(`  Log: ${item.logPath}`) }
  lines.push('', 'Please inspect the updated state/output, execute any follow-up action requested by the scheduled task or finished job, and report the result concisely. Do not claim completion if the task is still incomplete or failed.')
  return { summary, text: lines.join('\n') }
}
