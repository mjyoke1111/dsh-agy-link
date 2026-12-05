import { parsePrintTimeoutMinutes } from '../common/config.ts'
import type { AgyEvent, PluginConfig } from '../common/types.ts'
import type { RunningProcess } from '../host/runner.ts'

export interface ToolWatchdog {
  printTimeoutMinutes: number
  maxTurnMs: number | undefined
  attach: (proc: RunningProcess | null) => void
  markEvent: () => void
  trackStep: (ev: AgyEvent) => void
  stop: () => void
}

export interface ToolWatchdogOptions { isBackgroundAux?: boolean }

const SUBAGENT_COLLAB_TOOLS = new Set(['invoke_subagent', 'send_message', 'run_workflow', 'swarm'])
const BACKGROUND_WAIT_TOOLS = new Set(['schedule'])
const COMPLETED_STATES = new Set(['DONE', 'ERROR', 'CANCELED', 'CANCELLED', 'RUNNING'])
const FAILED_STATES = new Set(['ERROR', 'CANCELED', 'CANCELLED'])

function resolveWatchdogBudgets(cfg: PluginConfig, isBackgroundAux = false) {
  if (isBackgroundAux) {
    let pt = Math.max(1, Math.min(Math.ceil(cfg.timeoutMs / 60_000), 10))
    if (cfg.maxTurnMinutes > 0 && pt > cfg.maxTurnMinutes) pt = cfg.maxTurnMinutes
    const auxCap = cfg.timeoutMs > 0 ? Math.min(cfg.timeoutMs, 180_000) : 180_000
    const maxTurnMs = cfg.maxTurnMinutes > 0 ? Math.min(cfg.maxTurnMinutes * 60_000, auxCap) : auxCap
    return { printTimeoutMinutes: pt, longToolIdleMs: cfg.timeoutMs, generationIdleMs: cfg.timeoutMs, maxTurnMs }
  }
  let pt = parsePrintTimeoutMinutes(cfg.printTimeout, cfg.printTimeoutMs, 60)
  if (cfg.maxTurnMinutes > 0 && pt > cfg.maxTurnMinutes) pt = cfg.maxTurnMinutes
  const longToolIdleMs = cfg.longToolIdleMinutes > 0 ? cfg.longToolIdleMinutes * 60_000 : cfg.timeoutMs
  return {
    printTimeoutMinutes: pt, longToolIdleMs,
    generationIdleMs: Math.max(cfg.timeoutMs, 15 * 60_000),
    maxTurnMs: cfg.maxTurnMinutes > 0 ? cfg.maxTurnMinutes * 60_000 : undefined,
  }
}

const isToolCompleted = (ev: Extract<AgyEvent, { kind: 'step' }>): boolean =>
  ev.state !== undefined ? COMPLETED_STATES.has(ev.state) : (ev.tool?.output !== undefined || ev.tool?.error !== undefined)

const heartbeatMessage = (openCount: number, oldestAt: number, sinceOutput: number, longToolIdleMs: number): string => {
  const mins = Math.max(1, Math.round((Date.now() - (openCount === 0 && sinceOutput > 0 ? sinceOutput : oldestAt)) / 60_000))
  const budget = Math.round(longToolIdleMs / 60_000) + 'm'
  return openCount > 0
    ? `agy tool step still running: ${openCount} open, oldest ${mins}m (idle budget ${budget}) — the turn is waiting on agy`
    : `agy run still working: no new output for ${mins}m (idle budget ${budget}) — the turn is waiting on agy; press Stop to cancel`
}

export function createToolWatchdog(log: ((msg: string) => void) | undefined, cfg: PluginConfig, opts?: ToolWatchdogOptions): ToolWatchdog {
  const openToolKeys = new Set<string>()
  const openToolSince = new Map<string, number>()
  const bgWaitKeys = new Set<string>()
  const { printTimeoutMinutes, longToolIdleMs, generationIdleMs, maxTurnMs } = resolveWatchdogBudgets(cfg, opts?.isBackgroundAux === true)
  let runningProc: RunningProcess | null = null
  let awaitingSubagent = false, sawAnyEvent = false, lastOutputAt = 0, idleGraceExempt = false
  let toolHeartbeat: NodeJS.Timeout | null = null

  const syncIdleGraceExempt = (): void => {
    const next = awaitingSubagent || openToolKeys.size > 0 || bgWaitKeys.size > 0
    if (next === idleGraceExempt) return
    idleGraceExempt = next
    runningProc?.exemptIdleGrace(next)
  }
  const apply = (): void => { runningProc?.noteActivity(openToolKeys.size > 0 ? longToolIdleMs : generationIdleMs); syncIdleGraceExempt() }
  const stopTimer = (): void => { if (toolHeartbeat !== null) { clearInterval(toolHeartbeat); toolHeartbeat = null } }
  const startTimer = (): void => {
    if (toolHeartbeat !== null) return
    toolHeartbeat = setInterval(() => {
      if (openToolKeys.size === 0 && !sawAnyEvent) { stopTimer(); return }
      let oldest = Date.now()
      for (const t of openToolSince.values()) if (t < oldest) oldest = t
      log?.(heartbeatMessage(openToolKeys.size, oldest, lastOutputAt, longToolIdleMs))
    }, 300_000)
    toolHeartbeat.unref?.()
  }

  return {
    printTimeoutMinutes, maxTurnMs,
    attach: (proc) => { runningProc = proc; proc?.exemptIdleGrace(idleGraceExempt); apply() },
    markEvent: () => { sawAnyEvent = true; lastOutputAt = Date.now(); startTimer(); apply() },
    trackStep: (ev) => {
      if (ev.kind !== 'step') return
      if (ev.stepKind === 'tool' && ev.tool !== undefined) {
        if (SUBAGENT_COLLAB_TOOLS.has(ev.tool.name)) {
          const next = !((ev.state !== undefined && FAILED_STATES.has(ev.state)) || ev.tool.error !== undefined)
          if (awaitingSubagent !== next) { awaitingSubagent = next; syncIdleGraceExempt() }
        }
        const completed = isToolCompleted(ev)
        if (BACKGROUND_WAIT_TOOLS.has(ev.tool.name)) {
          const before = bgWaitKeys.size
          if (ev.state === 'RUNNING') bgWaitKeys.add(ev.stepKey)
          else if (completed) bgWaitKeys.delete(ev.stepKey)
          if (bgWaitKeys.size !== before) syncIdleGraceExempt()
        }
        if (!completed) {
          if (!openToolKeys.has(ev.stepKey)) { openToolKeys.add(ev.stepKey); openToolSince.set(ev.stepKey, Date.now()); apply(); startTimer() }
        } else if (openToolKeys.delete(ev.stepKey)) {
          openToolSince.delete(ev.stepKey); apply()
          if (openToolKeys.size === 0) stopTimer()
        }
      } else if (ev.stepKind === 'text' || ev.stepKind === 'thinking') {
        if (awaitingSubagent) { awaitingSubagent = false; syncIdleGraceExempt() }
        if (openToolKeys.size > 0) { openToolKeys.clear(); openToolSince.clear(); apply(); stopTimer() }
      }
    },
    stop: () => { stopTimer(); awaitingSubagent = false; openToolKeys.clear(); openToolSince.clear(); bgWaitKeys.clear(); syncIdleGraceExempt() },
  }
}
