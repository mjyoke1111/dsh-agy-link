import type { WatchedTaskLog } from './brain-poll.ts'
import type { ExtractedBackgroundSignals, WakeNoticeItem } from './schedule-parse.ts'

export interface PendingScheduleTimer { key: string; prompt: string; timerCondition: string; timer: NodeJS.Timeout }

export interface SessionWatchState {
  sessionKey: string; generation: number; wakesUsed: number; activeTurn: boolean; expiresAt: number
  brainDir: string | null; hasActiveTasks: boolean
  seenMessageKeys: Set<string>; knownTaskLogs: Map<string, WatchedTaskLog>; knownSubagents: Map<string, string>; seenWakeKeys: Set<string>
  schedules: Map<string, PendingScheduleTimer>; acpCleanups: Array<() => void>; pendingNotices: WakeNoticeItem[]
  coalesceTimer: NodeJS.Timeout | null; deferTimer: NodeJS.Timeout | null; dispatching: boolean
  acpReportText: string; acpReportTimer: NodeJS.Timeout | null
  acpDeferredTools: WakeNoticeItem[]; acpToolGraceTimer: NodeJS.Timeout | null
  acpOutstanding: Set<string>; detachedTasks: Set<string>; recurringCrons: Set<string>
  acpReportGen: number; acpLastReport: string; acpIdleTimer: NodeJS.Timeout | null; acpLastReportSeq: number
  announcementTurn: number; announcementNudges: number; announcementPending: string; announcementTimer: NodeJS.Timeout | null
}

export function createWatchState(sessionKey: string): SessionWatchState {
  return {
    sessionKey, generation: 0, wakesUsed: 0, activeTurn: false, expiresAt: 0, brainDir: null, hasActiveTasks: false,
    seenMessageKeys: new Set(), knownTaskLogs: new Map(), knownSubagents: new Map(), seenWakeKeys: new Set(),
    schedules: new Map(), acpCleanups: [], pendingNotices: [], coalesceTimer: null, deferTimer: null, dispatching: false,
    acpReportText: '', acpReportTimer: null, acpDeferredTools: [], acpToolGraceTimer: null,
    acpOutstanding: new Set(), detachedTasks: new Set(), recurringCrons: new Set(),
    acpReportGen: 0, acpIdleTimer: null, acpLastReport: '', acpLastReportSeq: 0,
    announcementTurn: -1, announcementNudges: 0, announcementPending: '', announcementTimer: null,
  }
}

export function isWatchStateIdle(st: SessionWatchState): boolean {
  return st.schedules.size === 0 && !st.hasActiveTasks && st.acpOutstanding.size === 0 && st.acpReportTimer === null && st.acpToolGraceTimer === null
}

export function hasAliveSubagent(st: SessionWatchState): boolean {
  for (const state of st.knownSubagents.values()) if (state === '' || state === 'SUBAGENT_STATE_ALIVE') return true
  return false
}

export function hasStandingBackgroundWork(st: SessionWatchState): boolean {
  return st.detachedTasks.size > 0 || st.recurringCrons.size > 0 || hasAliveSubagent(st)
}

export function recordStandingSignals(st: SessionWatchState, signals: ExtractedBackgroundSignals, transport: string): void {
  for (const killed of signals.killedTaskIds) {
    const token = killed.toLowerCase()
    st.detachedTasks.delete(token); st.recurringCrons.delete(token)
  }
  for (const tool of signals.backgroundTools) {
    if (tool.detached) st.detachedTasks.add((tool.taskId ?? tool.stepKey).toLowerCase())
  }
  if (transport === 'acp') {
    for (const cron of signals.recurringCrons) st.recurringCrons.add((cron.taskId ?? cron.stepKey).toLowerCase())
  }
}
