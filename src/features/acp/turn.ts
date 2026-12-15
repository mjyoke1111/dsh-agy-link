import { hasBackgroundHandoffText } from '../background/schedule-parse.ts'

export interface AcpTurnHost {
  subscribeSession(sessionId: string, listener: (u: Record<string, unknown>) => void): () => void
  request(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>
  cancelSession(sessionId: string): void
}

export interface AcpPromptOptions {
  sessionId: string; text: string; images?: readonly { data: string; mimeType: string }[]
  timeoutMs: number; idleTimeoutMs?: number; longToolIdleMs?: number; maxTurnMs?: number
  scheduleReleaseMs?: number; onScheduleRelease?: (info: { delayMs: number }) => void
  onKeepaliveReady?: (trigger: () => void) => void; hasBackgroundWork?: boolean
  checkBackgroundWork?: () => boolean | Promise<boolean>
  signal?: AbortSignal; onUpdate: (update: Record<string, unknown>) => void
}

const TERMINAL_TOOL_STATUS = new Set(['completed', 'failed', 'error', 'cancelled', 'canceled'])
const FAILED_TOOL_STATUS = new Set(['failed', 'error', 'cancelled', 'canceled'])
const SUBAGENT_TOOL_NAMES = new Set(['invoke_subagent', 'run_workflow', 'swarm'])
const BG_CAPABLE_TOOL_NAMES = new Set(['run_command', 'bash', 'execute_command', 'ops_bash', 'sh', 'shell', 'invoke_subagent', 'run_workflow', 'swarm'])

const hasCronExpr = (input: unknown): boolean => typeof input === 'object' && input !== null && ['CronExpression', 'cron_expression'].some((k) => { const v = (input as Record<string, unknown>)[k]; return typeof v === 'string' && v.trim() !== '' })
const hasDaemonFlag = (input: unknown): boolean => typeof input === 'object' && input !== null && (
  ['IsDaemon', 'is_daemon', 'run_in_background', 'background'].some((k) => { const v = (input as Record<string, unknown>)[k]; return v === true || (typeof v === 'string' && v.trim().toLowerCase() === 'true') })
  || (typeof (input as Record<string, unknown>).bgTaskId === 'string' && ((input as Record<string, unknown>).bgTaskId as string).trim() !== '')
)

function updateOutputText(update: Record<string, unknown>): string {
  const ro = update.rawOutput
  if (typeof ro === 'string') return ro
  if (ro && typeof ro === 'object') for (const k of ['output', 'text', 'result']) { const v = (ro as Record<string, unknown>)[k]; if (typeof v === 'string' && v !== '') return v }
  if (Array.isArray(update.content)) {
    const joined = update.content.map((item) => {
      if (!item || typeof item !== 'object') return ''
      const o = item as Record<string, unknown>
      if (typeof o.text === 'string') return o.text
      const inner = o.content as Record<string, unknown> | undefined
      return typeof inner?.text === 'string' ? inner.text : typeof (inner?.content as Record<string, unknown> | undefined)?.text === 'string' ? (inner!.content as Record<string, unknown>).text as string : ''
    }).filter(Boolean).join('\n')
    if (joined) return joined
  }
  if (ro && typeof ro === 'object') { try { return JSON.stringify(ro) } catch { /* ignore */ } }
  return ''
}

export const isScheduleToolName = (name: unknown): boolean => typeof name === 'string' && name.trim().toLowerCase() === 'schedule'

export function scheduleDurationSeconds(input: unknown): number {
  if (typeof input !== 'object' || input === null) return 0
  for (const k of ['DurationSeconds', 'duration_seconds']) {
    const raw = (input as Record<string, unknown>)[k]
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : Number.NaN
    if (Number.isFinite(n) && n > 0) return n
  }
  return 0
}

const isBgCapableTool = (normName: string, input: unknown, update: Record<string, unknown>): boolean =>
  BG_CAPABLE_TOOL_NAMES.has(normName)
  || (typeof update.kind === 'string' && update.kind.toLowerCase() === 'execute')
  || (typeof input === 'object' && input !== null && ['CommandLine', 'command_line', 'command'].some((k) => typeof (input as Record<string, unknown>)[k] === 'string'))

const isBgWorkUpdate = (name: unknown, input: unknown, update: Record<string, unknown>): boolean => {
  const norm = typeof name === 'string' ? name.trim().toLowerCase() : ''
  return SUBAGENT_TOOL_NAMES.has(norm) || (isScheduleToolName(norm) && hasCronExpr(input) && scheduleDurationSeconds(input) === 0) || hasDaemonFlag(input) || hasBackgroundHandoffText(updateOutputText(update))
}

export async function runAcpTurn(host: AcpTurnHost, opts: AcpPromptOptions): Promise<Record<string, unknown>> {
  if (opts.signal?.aborted) throw new Error('ACP session/prompt aborted')
  const idleMs = Math.max(0, opts.idleTimeoutMs ?? opts.timeoutMs), longToolIdleMs = Math.max(0, opts.longToolIdleMs ?? 0)
  const maxTurnMs = Math.max(0, opts.maxTurnMs ?? 0), scheduleReleaseMs = Math.max(0, opts.scheduleReleaseMs ?? 0)
  const activeTools = new Set<string>(), openBgTools = new Set<string>(), toolNames = new Map<string, string>()
  const schedules = new Map<string, { durationSeconds: number; done: boolean; failed: boolean }>()
  let hasBg = opts.hasBackgroundWork === true, lastActivityAt = Date.now(), settled = false, bgCheckInFlight = false
  let releaseTimer: NodeJS.Timeout | null = null, idleTimer: NodeJS.Timeout | null = null, turnTimer: NodeJS.Timeout | null = null
  let rejectPrompt: ((err: Error) => void) | null = null, resolvePrompt: ((res: Record<string, unknown>) => void) | null = null

  const clearTimers = () => {
    if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null }
    if (turnTimer !== null) { clearTimeout(turnTimer); turnTimer = null }
    if (releaseTimer !== null) { clearTimeout(releaseTimer); releaseTimer = null }
  }
  const failWith = (err: Error, cancel = true) => { if (settled) return; settled = true; clearTimers(); if (cancel) host.cancelSession(opts.sessionId); rejectPrompt?.(err) }
  const armIdle = () => {
    if (settled || idleMs <= 0) return
    if (idleTimer !== null) clearTimeout(idleTimer)
    const budget = activeTools.size > 0 && longToolIdleMs > 0 ? Math.max(idleMs, longToolIdleMs) : idleMs
    idleTimer = setTimeout(() => failWith(new Error(`ACP session/prompt timed out after ${budget}ms (idle)`)), budget)
    idleTimer.unref?.()
  }
  const canScheduleReleaseNow = (): boolean => {
    if (settled || scheduleReleaseMs <= 0 || hasBg || ![...schedules.values()].some((s) => s.durationSeconds > 0 && s.done && !s.failed)) return false
    for (const id of activeTools) if (!schedules.has(id)) return false
    for (const id of openBgTools) if (!schedules.has(id)) return false
    return true
  }
  const finishScheduleRelease = () => {
    if (settled || resolvePrompt === null || !canScheduleReleaseNow()) return
    const quiet = Date.now() - lastActivityAt
    if (quiet < scheduleReleaseMs) { armScheduleRelease(); return }
    settled = true; clearTimers()
    const validDurations = [...schedules.values()].filter((s) => s.durationSeconds > 0 && s.done && !s.failed).map((s) => s.durationSeconds)
    const delayMs = Math.max(500, Math.round(Math.max(...validDurations) * 1000))
    host.cancelSession(opts.sessionId); opts.onScheduleRelease?.({ delayMs })
    resolvePrompt({ stopReason: 'end_turn', _agyScheduleRelease: true, _agyScheduleDelayMs: delayMs })
  }
  const armScheduleRelease = () => {
    if (releaseTimer !== null) { clearTimeout(releaseTimer); releaseTimer = null }
    if (!canScheduleReleaseNow()) return
    const quiet = Date.now() - lastActivityAt
    if (quiet < scheduleReleaseMs) { releaseTimer = setTimeout(() => { releaseTimer = null; armScheduleRelease() }, scheduleReleaseMs - quiet); releaseTimer.unref?.(); return }
    if (settled || resolvePrompt === null || bgCheckInFlight) return
    if (opts.checkBackgroundWork) {
      let probe: boolean | Promise<boolean> = false
      try { probe = opts.checkBackgroundWork() } catch { probe = false }
      if (probe === true) { hasBg = true; return }
      if (probe && typeof (probe as Promise<boolean>).then === 'function') {
        bgCheckInFlight = true
        void (probe as Promise<boolean>).then(
          (busy) => { bgCheckInFlight = false; if (busy) { hasBg = true; return }; finishScheduleRelease() },
          () => { bgCheckInFlight = false; finishScheduleRelease() },
        )
        return
      }
    }
    finishScheduleRelease()
  }

  const unsubscribe = host.subscribeSession(opts.sessionId, (update) => {
    lastActivityAt = Date.now()
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') activeTools.clear()
    else if (kind === 'tool_call' || kind === 'tool_call_update') {
      const tcId = typeof update.toolCallId === 'string' ? update.toolCallId : '', status = typeof update.status === 'string' ? update.status.toLowerCase() : ''
      if (tcId) {
        const prevName = toolNames.get(tcId)
        const hasExplicitName = typeof update.name === 'string' && update.name !== ''
        const name = hasExplicitName ? update.name : (prevName ?? (typeof update.title === 'string' && update.title ? update.title : undefined))
        const normName = typeof name === 'string' ? name.trim().toLowerCase() : ''
        if (normName && (hasExplicitName || prevName === undefined)) toolNames.set(tcId, normName)
        const tracked = schedules.get(tcId), input = update.rawInput ?? update.args
        if (isScheduleToolName(name) || (name === undefined && tracked !== undefined)) {
          const duration = scheduleDurationSeconds(input) || tracked?.durationSeconds || 0
          if (duration > 0) schedules.set(tcId, { durationSeconds: duration, done: tracked?.done === true || status === 'completed', failed: FAILED_TOOL_STATUS.has(status) })
        }
        if (!FAILED_TOOL_STATUS.has(status) && isBgWorkUpdate(name, input, update)) hasBg = true
        if (TERMINAL_TOOL_STATUS.has(status)) { activeTools.delete(tcId); openBgTools.delete(tcId) }
        else { activeTools.add(tcId); if (isBgCapableTool(normName, input, update)) openBgTools.add(tcId) }
      }
    }
    armIdle(); armScheduleRelease(); opts.onUpdate(update)
  })
  opts.onKeepaliveReady?.(() => { if (!settled) { lastActivityAt = Date.now(); armIdle() } })
  const onAbort = () => failWith(new Error('ACP session/prompt aborted'))
  opts.signal?.addEventListener('abort', onAbort, { once: true })

  try {
    armIdle()
    if (maxTurnMs > 0) { turnTimer = setTimeout(() => failWith(new Error(`ACP session/prompt timed out after ${maxTurnMs}ms (maxTurn)`)), maxTurnMs); turnTimer.unref?.() }
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      rejectPrompt = reject; resolvePrompt = resolve
      const prompt: Array<Record<string, unknown>> = opts.images?.length
        ? [...opts.images.map((i) => ({ type: 'image', data: i.data, mimeType: i.mimeType })), { type: 'text', text: opts.text }]
        : [{ type: 'text', text: opts.text }]
      host.request('session/prompt', { sessionId: opts.sessionId, prompt }, 0).then(
        (res) => { if (!settled) { settled = true; clearTimers(); resolve(res) } },
        (err) => { if (!settled) { settled = true; clearTimers(); reject(err instanceof Error ? err : new Error(String(err))) } },
      )
    })
  } finally { clearTimers(); opts.signal?.removeEventListener('abort', onAbort); unsubscribe() }
}
