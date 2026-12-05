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
  signal?: AbortSignal; onUpdate: (update: Record<string, unknown>) => void
}

const TERMINAL_TOOL_STATUS = new Set(['completed', 'failed', 'error', 'cancelled', 'canceled'])
const FAILED_TOOL_STATUS = new Set(['failed', 'error', 'cancelled', 'canceled'])
const SUBAGENT_TOOL_NAMES = new Set(['invoke_subagent', 'run_workflow', 'swarm'])
const BG_HANDOFF_RE = /running as a background task|background task with task id:/i

const hasCronExpr = (input: unknown): boolean => typeof input === 'object' && input !== null && ['CronExpression', 'cron_expression'].some((k) => { const v = (input as Record<string, unknown>)[k]; return typeof v === 'string' && v.trim() !== '' })
const hasDaemonFlag = (input: unknown): boolean => typeof input === 'object' && input !== null && ['IsDaemon', 'is_daemon', 'run_in_background', 'background'].some((k) => { const v = (input as Record<string, unknown>)[k]; return v === true || (typeof v === 'string' && v.trim().toLowerCase() === 'true') })

function updateOutputText(update: Record<string, unknown>): string {
  const ro = update.rawOutput
  if (typeof ro === 'string') return ro
  if (ro && typeof ro === 'object') for (const k of ['output', 'text', 'result']) if (typeof (ro as Record<string, unknown>)[k] === 'string') return (ro as Record<string, unknown>)[k] as string
  if (Array.isArray(update.content)) {
    return update.content.map((item) => {
      if (!item || typeof item !== 'object') return ''
      const o = item as Record<string, unknown>
      return typeof o.text === 'string' ? o.text : typeof (o.content as Record<string, unknown> | undefined)?.text === 'string' ? (o.content as Record<string, unknown>).text as string : ''
    }).join('\n')
  }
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

const isBgWorkUpdate = (name: unknown, input: unknown, update: Record<string, unknown>): boolean => {
  const norm = typeof name === 'string' ? name.trim().toLowerCase() : ''
  return SUBAGENT_TOOL_NAMES.has(norm) || (isScheduleToolName(norm) && hasCronExpr(input) && scheduleDurationSeconds(input) === 0) || hasDaemonFlag(input) || BG_HANDOFF_RE.test(updateOutputText(update))
}

export async function runAcpTurn(host: AcpTurnHost, opts: AcpPromptOptions): Promise<Record<string, unknown>> {
  if (opts.signal?.aborted) throw new Error('ACP session/prompt aborted')
  const idleMs = Math.max(0, opts.idleTimeoutMs ?? opts.timeoutMs), longToolIdleMs = Math.max(0, opts.longToolIdleMs ?? 0)
  const maxTurnMs = Math.max(0, opts.maxTurnMs ?? 0), scheduleReleaseMs = Math.max(0, opts.scheduleReleaseMs ?? 0)
  const activeTools = new Set<string>(), schedules = new Map<string, { durationSeconds: number; done: boolean; failed: boolean }>()
  let hasBg = opts.hasBackgroundWork === true, lastActivityAt = Date.now(), settled = false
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
  const armScheduleRelease = () => {
    if (releaseTimer !== null) { clearTimeout(releaseTimer); releaseTimer = null }
    if (settled || scheduleReleaseMs <= 0 || hasBg || ![...schedules.values()].some((s) => s.durationSeconds > 0 && s.done && !s.failed)) return
    for (const id of activeTools) if (!schedules.has(id)) return
    const quiet = Date.now() - lastActivityAt
    if (quiet < scheduleReleaseMs) { releaseTimer = setTimeout(() => { releaseTimer = null; armScheduleRelease() }, scheduleReleaseMs - quiet); releaseTimer.unref?.(); return }
    if (settled || resolvePrompt === null) return
    settled = true; clearTimers()
    const delayMs = Math.max(500, Math.round(Math.max(...[...schedules.values()].map((s) => s.durationSeconds)) * 1000))
    host.cancelSession(opts.sessionId); opts.onScheduleRelease?.({ delayMs })
    resolvePrompt({ stopReason: 'end_turn', _agyScheduleRelease: true, _agyScheduleDelayMs: delayMs })
  }

  const unsubscribe = host.subscribeSession(opts.sessionId, (update) => {
    lastActivityAt = Date.now()
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') activeTools.clear()
    else if (kind === 'tool_call' || kind === 'tool_call_update') {
      const tcId = typeof update.toolCallId === 'string' ? update.toolCallId : '', status = typeof update.status === 'string' ? update.status.toLowerCase() : ''
      if (tcId) {
        const name = typeof update.name === 'string' && update.name ? update.name : update.title, tracked = schedules.get(tcId)
        if (isScheduleToolName(name) || (name === undefined && tracked !== undefined)) {
          const duration = scheduleDurationSeconds(update.rawInput ?? update.args) || tracked?.durationSeconds || 0
          if (duration > 0) schedules.set(tcId, { durationSeconds: duration, done: tracked?.done === true || status === 'completed', failed: FAILED_TOOL_STATUS.has(status) })
        }
        if (!FAILED_TOOL_STATUS.has(status) && isBgWorkUpdate(name, update.rawInput ?? update.args, update)) hasBg = true
        if (TERMINAL_TOOL_STATUS.has(status)) activeTools.delete(tcId); else activeTools.add(tcId)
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
