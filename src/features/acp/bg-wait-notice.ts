import type { AgyEvent } from '../../common/types.ts'
import type { AttemptDeps, AttemptInput, createAttemptRecorder } from '../../provider/attempt.ts'
import { mergeSentImageIds } from '../../provider/finalize.ts'
import { confirmedPrefix } from '../../provider/system-budget.ts'

export interface ActiveBackgroundTaskSummary { taskId: string; lastLine: string; startedAt: number; lastAt: number }

export function persistInterimAcpBinding(opts: {
  deps: AttemptDeps; input: AttemptInput; recorder: ReturnType<typeof createAttemptRecorder>; sid: string
}): boolean {
  const { deps, input, recorder, sid } = opts
  if (input.isAux || !input.persistBinding || !input.sessionAccountKey || !sid || deps.isSuperseded(input.sessionKey, recorder.rec)) return false
  const existing = deps.store.get(input.sessionAccountKey)
  if (existing?.conversationId === sid) return false
  const resolvedCwd = input.binding?.cwd || existing?.cwd || input.workspaceRoot
  const inputTokens = input.binding?.lastInputTokens ?? existing?.lastInputTokens
  deps.store.set(input.sessionAccountKey, {
    conversationId: sid,
    lastMessageCount: input.binding?.lastMessageCount ?? existing?.lastMessageCount ?? 0,
    updatedAt: Date.now(),
    model: input.activeModel,
    ...confirmedPrefix(input.binding, sid),
    sentImageIds: mergeSentImageIds(input.binding?.sentImageIds ?? existing?.sentImageIds, []),
    ...(typeof inputTokens === 'number' && inputTokens > 0 ? { lastInputTokens: inputTokens } : {}),
    ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
  })
  return true
}

export interface BackgroundWaitMonitorOptions {
  getActiveTasks: () => readonly ActiveBackgroundTaskSummary[]
  emitNotice: (stepKey: string, text: string, raw: unknown) => void
  quietMs?: number; checkIntervalMs?: number; now?: () => number
}

export class BackgroundWaitMonitor {
  private sawMainText = false
  private lastEventAt = 0
  private notified = false
  private timer: NodeJS.Timeout | null = null
  private readonly quietMs: number
  private readonly checkIntervalMs: number
  private readonly now: () => number

  constructor(private readonly opts: BackgroundWaitMonitorOptions) {
    this.quietMs = opts.quietMs ?? 12_000
    this.checkIntervalMs = opts.checkIntervalMs ?? 3_000
    this.now = opts.now ?? (() => Date.now())
  }

  start(): void {
    if (this.timer !== null) return
    this.timer = setInterval(() => this.check(), this.checkIntervalMs)
    this.timer.unref?.()
  }

  stop(): void { if (this.timer !== null) { clearInterval(this.timer); this.timer = null } }

  noteEvent(ev: AgyEvent): void {
    if (ev.kind === 'step' && ev.stepKind === 'subagent') return
    this.lastEventAt = this.now()
    if (ev.kind === 'step' && ev.stepKind === 'text' && ev.text.trim() !== '') this.sawMainText = true
  }

  check(): boolean {
    if (this.notified || !this.sawMainText || this.lastEventAt === 0 || this.now() - this.lastEventAt < this.quietMs) return false
    const tasks = this.opts.getActiveTasks()
    if (tasks.length === 0) return false
    this.notified = true
    const ids = tasks.map((t) => t.taskId)
    const text = `[Background wait] Main reply finished; agy is waiting for ${tasks.length} background task(s) (${ids.join(', ')}) before ending this turn. Stopping now will also cancel them.\n`
    this.opts.emitNotice(`acp-bg-wait-${ids[0]!}`, text, { kind: 'acp-bg-wait', tasks: ids })
    return true
  }
}

export function createBackgroundWaitMonitor(
  subTracker: { activeBackgroundTasks: () => readonly ActiveBackgroundTaskSummary[] } | null,
  recorder: ReturnType<typeof createAttemptRecorder>,
): BackgroundWaitMonitor | null {
  if (!subTracker) return null
  return new BackgroundWaitMonitor({
    getActiveTasks: () => subTracker.activeBackgroundTasks(),
    emitNotice: (stepKey, text, raw) => recorder.rec.append({ kind: 'step', stepKey, stepKind: 'subagent', text, raw }),
  })
}
