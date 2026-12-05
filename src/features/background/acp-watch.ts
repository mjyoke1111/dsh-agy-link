import type { BackgroundAttemptSettledInfo } from '../../common/background-types.ts'
import type { WakeNoticeItem } from './schedule-parse.ts'
import { hasStandingBackgroundWork, type SessionWatchState } from './watch-state.ts'

const TERMINAL_TOOL_STATUS = new Set(['completed', 'failed', 'error', 'cancelled', 'canceled'])

export interface AcpWatchHost {
  readonly disposed: boolean; readonly acpReportSilenceMs: number; readonly acpReportUsageGraceMs: number
  readonly acpToolGraceMs: number; readonly acpReportWindowMs: number
  log?(msg: string): void; isArchived?(sessionKey: string): boolean
  presentAcpReport?: (sessionKey: string, text: string) => Promise<boolean | number>
  hasArmedGoal?: (sessionKey: string) => boolean | Promise<boolean>
  retainAcpSession?: (sessionId: string, sessionKey: string) => () => void
  enqueueWake(st: SessionWatchState, item: WakeNoticeItem): void
  releaseAcp(st: SessionWatchState): void
  cancelMatchingScheduleTimers(st: SessionWatchState, item: WakeNoticeItem): void
  countDirectPresentation(): void
}

export function attachAcpWatch(
  host: AcpWatchHost, st: SessionWatchState, proc: NonNullable<BackgroundAttemptSettledInfo['acpProcess']>, sid: string, turnGen: number, outstanding: readonly string[] = [],
): void {
  host.releaseAcp(st)
  st.acpReportText = ''; st.acpReportGen = turnGen; st.acpDeferredTools = []; st.acpOutstanding = new Set(outstanding)
  st.acpCleanups.push(proc.subscribeSession(sid, (update) => {
    if (host.disposed || st.generation !== turnGen || st.activeTurn) return
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
    if (kind === 'tool_call_update') onToolUpdate(host, st, turnGen, update)
    else if (kind === 'agent_message_chunk') {
      const text = typeof (update.content as { text?: unknown } | undefined)?.text === 'string' ? (update.content as { text: string }).text : ''
      if (text) { st.acpReportText += text; armAcpReportFlush(host, st, turnGen, host.acpReportSilenceMs) }
    } else if (kind === 'usage_update' && st.acpReportText.trim()) armAcpReportFlush(host, st, turnGen, host.acpReportUsageGraceMs)
  }))
  if (st.acpIdleTimer !== null) { clearTimeout(st.acpIdleTimer); st.acpIdleTimer = null }
  if (host.retainAcpSession) st.acpCleanups.push(host.retainAcpSession(sid, st.sessionKey))
}

function onToolUpdate(host: AcpWatchHost, st: SessionWatchState, turnGen: number, update: Record<string, unknown>): void {
  const status = typeof update.status === 'string' ? update.status.toLowerCase() : ''
  if (!TERMINAL_TOOL_STATUS.has(status)) return
  const title = typeof update.title === 'string' && update.title ? update.title : 'ACP background tool'
  const callId = typeof update.toolCallId === 'string' ? update.toolCallId : title, wakeKey = `acp-tool:${callId}:${status}`
  if (st.seenWakeKeys.has(wakeKey)) return
  st.seenWakeKeys.add(wakeKey); st.acpOutstanding.delete(callId)
  if (st.acpOutstanding.size === 0) armAcpIdleRelease(host, st, turnGen)
  st.acpDeferredTools.push({ kind: 'acp', label: `${title} (${status})`, detail: `ACP tool ${status}`, sender: callId })
  if (st.acpToolGraceTimer !== null) return
  st.acpToolGraceTimer = setTimeout(() => {
    st.acpToolGraceTimer = null
    if (!host.disposed && st.generation === turnGen && !st.activeTurn) for (const it of st.acpDeferredTools.splice(0)) host.enqueueWake(st, it)
  }, host.acpToolGraceMs)
  st.acpToolGraceTimer.unref?.()
}

export function armAcpIdleRelease(host: AcpWatchHost, st: SessionWatchState, turnGen: number): void {
  if (st.acpIdleTimer !== null) clearTimeout(st.acpIdleTimer)
  st.acpIdleTimer = setTimeout(() => {
    st.acpIdleTimer = null
    if (host.disposed || st.generation !== turnGen) return
    if (st.acpOutstanding.size > 0 || st.schedules.size > 0 || st.acpReportTimer !== null || hasStandingBackgroundWork(st)) return
    st.hasActiveTasks = false; host.releaseAcp(st)
  }, host.acpReportWindowMs)
  st.acpIdleTimer.unref?.()
}

export function armAcpReportFlush(host: AcpWatchHost, st: SessionWatchState, turnGen: number, delayMs: number): void {
  if (st.acpReportTimer !== null) clearTimeout(st.acpReportTimer)
  st.acpReportTimer = setTimeout(() => {
    st.acpReportTimer = null
    if (!host.disposed && st.generation === turnGen && !st.activeTurn) void flushAcpReport(host, st)
  }, delayMs)
  st.acpReportTimer.unref?.()
}

export async function flushAcpReport(host: AcpWatchHost, st: SessionWatchState): Promise<void> {
  const text = st.acpReportText.trim()
  if (!text) return
  st.acpReportText = ''; st.acpDeferredTools = []
  if (st.acpToolGraceTimer !== null) { clearTimeout(st.acpToolGraceTimer); st.acpToolGraceTimer = null }
  const reportGen = st.acpReportGen
  const goalArmed = await Promise.resolve(host.hasArmedGoal?.(st.sessionKey) ?? false).catch(() => false)
  if (!stillOwns(host, st, reportGen)) return
  if (!goalArmed && host.presentAcpReport) {
    const shown = await host.presentAcpReport(st.sessionKey, text).catch(() => false as const)
    if (!stillOwns(host, st, reportGen)) return
    if (shown !== false) {
      st.acpLastReport = text; st.acpLastReportSeq = typeof shown === 'number' ? shown : 0
      host.countDirectPresentation()
      host.log?.(`[background-wakeup] presented ACP report directly in session=${st.sessionKey} (${text.length} chars)`)
      host.cancelMatchingScheduleTimers(st, { kind: 'acp', label: 'ACP post-turn report', detail: text.slice(0, 240) })
      if (st.schedules.size === 0 && st.acpOutstanding.size === 0 && !hasStandingBackgroundWork(st)) { st.hasActiveTasks = false; host.releaseAcp(st) }
      return
    }
  }
  st.acpLastReport = text
  host.enqueueWake(st, { kind: 'acp', label: goalArmed ? 'ACP post-turn report (goal armed)' : 'ACP post-turn message', detail: text.slice(0, 240) })
}

export const stillOwns = (host: AcpWatchHost, st: SessionWatchState, turnGen: number): boolean =>
  !host.disposed && st.generation === turnGen && !st.activeTurn && !host.isArchived?.(st.sessionKey)

export function noteAcpReport(st: SessionWatchState, text: string, seq: number): void {
  const want = text.trim()
  st.acpLastReport = want; st.acpLastReportSeq = seq
  if (!want || st.acpReportText.trim() !== want) return
  st.acpReportText = ''
  if (st.acpReportTimer !== null) { clearTimeout(st.acpReportTimer); st.acpReportTimer = null }
}
