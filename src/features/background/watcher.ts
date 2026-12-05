import { boundContextSummary, createUserMessage } from '@deepseek-ai/dsh-llm'
import { AGY_LINK_NOTICE_KIND, agyLinkNoticeSource } from '../../common/agy-link-source.ts'
import { buildAnnouncementNudgeText, finalAssistantText, hasToolActivity, isInProgressAnnouncement } from '../../common/announcement.ts'
import type { BackgroundAttemptSettledInfo, BackgroundTurnObserver, BackgroundWakeStatus } from '../../common/background-types.ts'
import type { PluginConfig } from '../../common/types.ts'
import { findBrainDir } from '../../runtime/agy/db/paths.ts'
import { attachAcpWatch, noteAcpReport, type AcpWatchHost } from './acp-watch.ts'
import { baselineSessionBrain, pollSessionBrainDir } from './brain-poll.ts'
import { buildWakeupMessageText, extractAttemptBackgroundSignals, matchesTimerCondition, type ExtractedBackgroundSignals, type WakeNoticeItem } from './schedule-parse.ts'
import { createWatchState, hasStandingBackgroundWork, isWatchStateIdle, recordStandingSignals, type SessionWatchState } from './watch-state.ts'

export interface AgentLike {
  readonly status?: string
  readonly inbox?: { readonly nextTurn?: ReadonlyArray<{ readonly source?: { readonly plugin?: unknown; readonly form?: unknown } }> }
  followup?(msg: ReturnType<typeof createUserMessage>): void
  whenIdle?(): Promise<void>
}

export interface BackgroundWakeWatcherOptions {
  getConfig: () => PluginConfig; resolveAgent: (sessionId: string) => Promise<AgentLike | null>
  isArchived?: (sessionId: string) => boolean; getActiveRun?: (sessionId: string) => { isSettled: boolean } | undefined
  retainAcpSession?: (sessionId: string, sessionKey: string) => () => void; hasActiveAcpWork?: (sessionKey: string) => boolean
  presentAcpReport?: (sessionId: string, text: string) => Promise<boolean | number>
  hasArmedGoal?: (sessionId: string) => boolean | Promise<boolean>; log?: (msg: string) => void
  pollIntervalMs?: number; coalesceMs?: number; acpReportSilenceMs?: number
  acpReportUsageGraceMs?: number; acpToolGraceMs?: number; acpReportWindowMs?: number; announcementNudgeDelayMs?: number
}

const arm = (fn: () => void, ms: number): NodeJS.Timeout => { const t = setTimeout(fn, ms); t.unref?.(); return t }
const dropTimer = (t: NodeJS.Timeout | null): null => { if (t !== null) clearTimeout(t); return null }

export class BackgroundWakeWatcher implements BackgroundTurnObserver, AcpWatchHost {
  private readonly sessions = new Map<string, SessionWatchState>()
  private pollTimer: NodeJS.Timeout | null = null
  disposed = false
  private readonly pollIntervalMs: number; private readonly coalesceMs: number
  readonly acpReportSilenceMs: number; readonly acpReportUsageGraceMs: number
  readonly acpToolGraceMs: number; readonly acpReportWindowMs: number
  private readonly announcementNudgeDelayMs: number
  private directPresentations = 0; private followupWakes = 0; private announcementNudges = 0

  get log() { return (msg: string) => this.opts.log?.(msg) }
  get presentAcpReport() { return this.opts.presentAcpReport }
  get hasArmedGoal() { return this.opts.hasArmedGoal }
  get retainAcpSession() { return this.opts.retainAcpSession }
  isArchived(sessionKey: string): boolean { return this.opts.isArchived?.(sessionKey) ?? false }
  countDirectPresentation(): void { this.directPresentations += 1 }
  pollNow(): void { this.pollAll() }

  constructor(private readonly opts: BackgroundWakeWatcherOptions) {
    this.pollIntervalMs = Math.max(50, opts.pollIntervalMs ?? 2_500)
    this.coalesceMs = Math.max(20, opts.coalesceMs ?? 350)
    this.acpReportSilenceMs = Math.max(50, opts.acpReportSilenceMs ?? 700)
    this.acpReportUsageGraceMs = Math.max(50, opts.acpReportUsageGraceMs ?? 350)
    this.acpToolGraceMs = Math.max(0, opts.acpToolGraceMs ?? 2_200)
    this.acpReportWindowMs = Math.max(0, opts.acpReportWindowMs ?? 4_000)
    this.announcementNudgeDelayMs = Math.max(0, opts.announcementNudgeDelayMs ?? 6_000)
  }

  private getOrCreateSession(sessionKey: string): SessionWatchState {
    let st = this.sessions.get(sessionKey)
    if (!st) { st = createWatchState(sessionKey); this.sessions.set(sessionKey, st) }
    return st
  }

  adopt(st: SessionWatchState): void {
    if (this.disposed) return
    const prev = this.sessions.get(st.sessionKey)
    if (prev && prev !== st) this.clearSessionWatches(prev)
    this.sessions.set(st.sessionKey, st)
  }

  noteNotice(sessionKey: string, item: WakeNoticeItem): void {
    const cfg = !this.disposed && sessionKey ? this.opts.getConfig() : null
    if (cfg?.enabled && cfg.backgroundWakeup) this.enqueueWake(this.getOrCreateSession(sessionKey), item)
  }

  onHumanTurn(sessionKey: string): void {
    const st = !this.disposed && sessionKey ? this.sessions.get(sessionKey) : undefined
    if (!st) return
    st.generation += 1; st.wakesUsed = 0; this.clearSessionWatches(st)
  }

  noteAcpReport(sessionKey: string, text: string, seq: number): void {
    const st = this.sessions.get(sessionKey); if (st) noteAcpReport(st, text, seq)
  }

  onAttemptStart(sessionKey: string): void {
    if (this.disposed || !sessionKey) return
    const st = this.getOrCreateSession(sessionKey)
    st.activeTurn = true; this.cancelAnnouncementNudge(st); st.deferTimer = dropTimer(st.deferTimer)
  }

  private cancelAnnouncementNudge(st: SessionWatchState): void {
    st.announcementTimer = dropTimer(st.announcementTimer); st.announcementPending = ''
  }

  onAttemptSettled(info: BackgroundAttemptSettledInfo): void {
    if (this.disposed || !info.sessionKey) return
    const st = this.getOrCreateSession(info.sessionKey)
    st.activeTurn = false
    let cachedSignals: ExtractedBackgroundSignals | undefined
    const getSignals = () => (cachedSignals ??= extractAttemptBackgroundSignals(info.recording))
    this.maybeNudgeAnnouncement(st, info, getSignals)

    const cfg = this.opts.getConfig()
    if (!cfg.enabled || !cfg.backgroundWakeup) return
    if (this.opts.isArchived?.(info.sessionKey)) { this.clearSessionWatches(st); return }
    if (info.superseded || info.failure !== null) return

    const signals = getSignals()
    if (signals.ignoredRecurringCron && info.transport === 'cli') {
      this.opts.log?.(`[background-wakeup] session=${info.sessionKey}: recurring cron schedule does not persist across CLI -p exit; use one-shot DurationSeconds or ACP transport`)
    }
    const ttlMs = Math.max(1, cfg.backgroundWakeupTtlMinutes) * 60_000
    const brainDir = info.conversationId ? findBrainDir(info.conversationId, info.accountHome) : null
    if (brainDir) st.brainDir = brainDir
    const aliveSubagents = brainDir ? baselineSessionBrain(st, brainDir) : false
    recordStandingSignals(st, signals, info.transport)
    const hasPendingTasks = signals.backgroundTools.length > 0 || aliveSubagents || hasStandingBackgroundWork(st)
    if (signals.schedules.length === 0 && !hasPendingTasks) { if (isWatchStateIdle(st)) this.releaseAcp(st); return }

    const maxScheduleDelay = signals.schedules.reduce((m, s) => Math.max(m, s.delayMs), 0)
    st.expiresAt = Math.max(st.expiresAt, Date.now() + Math.max(ttlMs, maxScheduleDelay + 15_000))
    st.hasActiveTasks = st.hasActiveTasks || hasPendingTasks
    const turnGen = st.generation
    for (const s of signals.schedules) this.armScheduleTimer(st, turnGen, s.stepKey, Math.min(s.delayMs, ttlMs), s.prompt, s.timerCondition, info.transport)
    if (info.transport === 'acp' && info.acpProcess && info.acpSessionId) {
      attachAcpWatch(this, st, info.acpProcess, info.acpSessionId, turnGen, signals.backgroundTools.filter((t) => !t.detached).map((t) => t.stepKey))
    }
    if (hasPendingTasks && st.brainDir) this.ensurePollLoop()
  }

  private maybeNudgeAnnouncement(st: SessionWatchState, info: BackgroundAttemptSettledInfo, getSignals: () => ExtractedBackgroundSignals): void {
    if (this.disposed || this.opts.isArchived?.(info.sessionKey) || info.superseded || info.failure !== null) return
    if (!this.opts.getConfig().enabled || st.announcementNudges >= 3 || st.announcementTurn === st.generation) return
    const text = finalAssistantText(info.recording)
    if (!isInProgressAnnouncement(text) || !hasToolActivity(info.recording)) return
    const signals = getSignals()
    if (signals.backgroundTools.length > 0 || signals.schedules.length > 0 || (info.transport === 'acp' && signals.recurringCrons.length > 0)) return
    if (st.acpOutstanding.size > 0 || hasStandingBackgroundWork(st)) return
    st.announcementTurn = st.generation; st.announcementNudges += 1; this.announcementNudges += 1
    st.announcementPending = buildAnnouncementNudgeText(text)
    dropTimer(st.announcementTimer)
    st.announcementTimer = arm(() => { st.announcementTimer = null; void this.tryDispatch(st.sessionKey) }, this.announcementNudgeDelayMs)
    this.opts.log?.(`[announcement-nudge] session=${info.sessionKey}: turn ended on a status announcement; continuing once`)
  }

  private armScheduleTimer(st: SessionWatchState, turnGen: number, key: string, delayMs: number, prompt: string, timerCondition: string, transport: string): void {
    const existing = st.schedules.get(key); if (existing) clearTimeout(existing.timer)
    const timer = arm(() => {
      st.schedules.delete(key)
      if (this.disposed || st.generation !== turnGen) return
      const wakeKey = `sched:${key}:${turnGen}`
      if (st.seenWakeKeys.has(wakeKey)) return
      st.seenWakeKeys.add(wakeKey)
      this.enqueueWake(st, { kind: 'schedule', label: 'Scheduled timer', detail: prompt })
    }, transport === 'acp' ? delayMs + 2_000 : delayMs)
    st.schedules.set(key, { key, prompt, timerCondition, timer })
  }

  private ensurePollLoop(): void {
    if (this.pollTimer !== null || this.disposed) return
    this.pollTimer = setInterval(() => this.pollAll(), this.pollIntervalMs); this.pollTimer.unref?.()
  }

  private stopPollLoopIfIdle(): void {
    if (this.pollTimer !== null && !Array.from(this.sessions.values()).some((s) => s.hasActiveTasks && !s.activeTurn)) {
      clearInterval(this.pollTimer); this.pollTimer = null
    }
  }

  private pollAll(): void {
    const cfg = !this.disposed ? this.opts.getConfig() : null
    if (!cfg?.enabled || !cfg.backgroundWakeup) return
    const now = Date.now()
    for (const st of Array.from(this.sessions.values())) {
      if (this.opts.isArchived?.(st.sessionKey)) { this.clearSessionWatches(st); continue }
      if (st.expiresAt > 0 && now > st.expiresAt) {
        if (hasStandingBackgroundWork(st) || this.opts.hasActiveAcpWork?.(st.sessionKey) === true) st.expiresAt = now + Math.max(1, cfg.backgroundWakeupTtlMinutes) * 60_000
        else { this.clearSessionWatches(st); continue }
      }
      if (!st.hasActiveTasks || st.activeTurn || !st.brainDir) continue
      const res = pollSessionBrainDir(st, st.brainDir, (item) => {
        if (item.kind === 'task-log' && item.sender) st.detachedTasks.delete(item.sender.toLowerCase())
        this.enqueueWake(st, item)
      }, st.acpLastReport ? [st.acpLastReport] : [])
      if (res.stoppedByServer) { st.hasActiveTasks = false; st.detachedTasks.clear(); st.recurringCrons.clear(); this.releaseAcp(st) }
    }
    this.stopPollLoopIfIdle()
  }

  cancelMatchingScheduleTimers(st: SessionWatchState, item: WakeNoticeItem): void {
    if (item.kind === 'schedule') return
    for (const [k, s] of Array.from(st.schedules.entries())) {
      if (matchesTimerCondition(s.timerCondition, item.sender ?? item.label)) { clearTimeout(s.timer); st.schedules.delete(k) }
    }
  }

  enqueueWake(st: SessionWatchState, item: WakeNoticeItem): void {
    if (this.disposed || this.opts.isArchived?.(st.sessionKey)) return
    this.cancelMatchingScheduleTimers(st, item); st.pendingNotices.push(item)
    if (st.coalesceTimer === null) st.coalesceTimer = arm(() => { st.coalesceTimer = null; void this.tryDispatch(st.sessionKey) }, this.coalesceMs)
  }

  private scheduleDefer(st: SessionWatchState, delayMs: number): void {
    if (!this.disposed && st.deferTimer === null) st.deferTimer = arm(() => { st.deferTimer = null; void this.tryDispatch(st.sessionKey) }, delayMs)
  }

  private async tryDispatch(sessionKey: string): Promise<void> {
    const st = this.sessions.get(sessionKey)
    const nudge = Boolean(st?.announcementPending)
    if (!st || this.disposed || st.dispatching || (st.pendingNotices.length === 0 && !nudge)) return
    const cfg = this.opts.getConfig()
    if (!cfg.enabled || (!cfg.backgroundWakeup && !nudge) || this.opts.isArchived?.(sessionKey)) { this.clearSessionWatches(st); return }
    const maxWakes = Math.max(1, cfg.backgroundWakeupMaxPerSession)
    if (st.pendingNotices.length > 0 && st.wakesUsed >= maxWakes) {
      st.pendingNotices = []
      if (!nudge) {
        this.clearSessionWatches(st)
        this.opts.log?.(`[background-wakeup] session=${sessionKey}: reached max wakes (${maxWakes}); pausing until next human turn`)
        return
      }
    }
    st.dispatching = true
    try {
      const liveRun = this.opts.getActiveRun?.(sessionKey)
      if (liveRun && !liveRun.isSettled) { this.scheduleDefer(st, 1_500); return }
      const agent = await this.opts.resolveAgent(sessionKey).catch(() => null)
      if (!agent || typeof agent.followup !== 'function') { st.pendingNotices = []; this.cancelAnnouncementNudge(st); return }
      if (agent.status === 'running') {
        if (typeof agent.whenIdle === 'function') void Promise.race([agent.whenIdle(), new Promise((r) => setTimeout(r, 2_000))]).then(() => this.tryDispatch(sessionKey)).catch(() => undefined)
        else this.scheduleDefer(st, 1_500)
        return
      }
      const nextTurn = agent.inbox?.nextTurn
      if (Array.isArray(nextTurn) && nextTurn.some((m) => m?.source?.kind === AGY_LINK_NOTICE_KIND && m?.source?.form === 'notice')) return
      const items = st.pendingNotices.splice(0)
      const { summary, text } = items.length > 0 ? buildWakeupMessageText(items) : { summary: 'turn ended on a status announcement · continuing', text: st.announcementPending }
      st.announcementPending = ''
      if (items.length > 0) st.wakesUsed += 1
      if (st.schedules.size === 0 && st.acpOutstanding.size === 0 && !hasStandingBackgroundWork(st)) { st.hasActiveTasks = false; this.releaseAcp(st) }
      this.followupWakes += 1
      agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: agyLinkNoticeSource(boundContextSummary(summary)) }))
      this.opts.log?.(`[background-wakeup] woken session=${sessionKey} (${summary})`)
    } finally { st.dispatching = false; this.stopPollLoopIfIdle() }
  }

  releaseAcp(st: SessionWatchState): void { for (const fn of st.acpCleanups.splice(0)) { try { fn() } catch { /* ignore */ } } }

  private clearSessionWatches(st: SessionWatchState): void {
    st.hasActiveTasks = false; st.expiresAt = 0; this.cancelAnnouncementNudge(st)
    st.acpOutstanding.clear(); st.detachedTasks.clear(); st.recurringCrons.clear()
    st.pendingNotices = []; st.acpReportText = ''; st.acpReportGen = 0; st.acpDeferredTools = []
    st.acpReportTimer = dropTimer(st.acpReportTimer); st.acpToolGraceTimer = dropTimer(st.acpToolGraceTimer)
    st.acpIdleTimer = dropTimer(st.acpIdleTimer); st.coalesceTimer = dropTimer(st.coalesceTimer); st.deferTimer = dropTimer(st.deferTimer)
    for (const s of st.schedules.values()) clearTimeout(s.timer)
    st.schedules.clear(); this.releaseAcp(st); this.stopPollLoopIfIdle()
  }

  status(): BackgroundWakeStatus {
    const cfg = this.opts.getConfig()
    let pendingTimers = 0, pendingTasks = 0, pendingAcpTools = 0, activeWatches = 0
    for (const st of this.sessions.values()) {
      if (st.schedules.size > 0 || st.hasActiveTasks) activeWatches += 1
      pendingTimers += st.schedules.size
      if (st.hasActiveTasks) pendingTasks += 1
      pendingAcpTools += st.acpOutstanding.size
    }
    return {
      enabled: cfg.enabled && cfg.backgroundWakeup, activeWatches, pendingTimers, pendingTasks,
      directPresentations: this.directPresentations, followupWakes: this.followupWakes, pendingAcpTools, announcementNudges: this.announcementNudges,
    }
  }

  dispose(): void {
    this.disposed = true
    if (this.pollTimer !== null) { clearInterval(this.pollTimer); this.pollTimer = null }
    for (const st of this.sessions.values()) this.clearSessionWatches(st)
    this.sessions.clear()
  }
}
