// Header chip: which seat is working right now, and the way into the Orchestration page.
//
// The point is that Orchestrator sessions change driver mid-turn: this chip says
// "planner: orchestrator neon" then "executor: hydrogen" without opening
// anything, and clicking it opens the page with the whole picture.
//
// It is the ONE header entry for orchestration + live subagents: the count of
// running subagents/tasks comes from the /status tracker (`liveRunning`), which
// every host answers, so the chip stays informative even while the orchestration
// snapshot itself is unavailable. The standalone count pill is therefore not
// rendered next to it on hosts that can open the page.

import { translateOr } from '../i18n-bridge.ts'
import { h } from '../react.ts'
import { Button } from '../ui/Button.ts'
import { isUiVisible, useAgyStatus } from '../status.ts'
import { useOrchestration } from '../orchestration/data.ts'
import { canOpenOrchestrationTab, openOrchestrationTab } from '../orchestration/tab.ts'

const PLANNER = '#8b5cf6'
const EXECUTOR = '#10b981'

const LABEL: Record<string, string> = { planner: 'Planner', executor: 'Executor', unknown: 'Model' }

export interface OrchestrationButtonProps {
  t: (key: string, vars?: Record<string, string | number>) => string
  sessionId?: string
  /** Live subagents/background tasks for this session, from the /status tracker. */
  liveRunning?: number
}

/**
 * The chip: seat and workload once a turn has run, and a plain "Orchestration" entry
 * before that. It deliberately stays visible on any host with a right Sidebar —
 * the page has its own empty state, and a control that only appears after the
 * fact is a control nobody finds.
 */
export function OrchestrationButton(props: OrchestrationButtonProps): unknown {
  const { status } = useAgyStatus()
  const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
  // Pass the visibility decision INTO the hook: calling it unconditionally kept
  // a 1.2s/5s `/orchestration` poll alive while the chip itself was hidden
  // (issue #269). `enabled` is a hook dependency, so flipping the toggle starts
  // or stops the loop without remounting.
  const visible = isUiVisible(status, 'showOrchestration') && canOpenOrchestrationTab(status)
  const { snapshot, unavailable } = useOrchestration(sessionId, visible)
  if (!visible) return null
  const liveRunning = Math.max(0, Math.floor(props.liveRunning ?? 0))
  const style = { padding: '2px 8px', fontSize: '11px', gap: '4px' } as const
  const open = (): void => {
    openOrchestrationTab()
  }
  const count = (n: number): unknown =>
    h('span', { style: { color: EXECUTOR, fontSize: '10.5px', fontWeight: 700 } }, String(n))
  if (snapshot === null) {
    return h(
      Button,
      {
        variant: 'pill',
        title: unavailable
          ? translateOr('orchestration.openUnavailable', 'Open Orchestration (host does not provide orchestration data yet; restarting DSH may help)')
          : liveRunning > 0
            ? translateOr('orchestration.openLive', liveRunning === 1 ? 'Open Orchestration · {count} subagent/background task running' : 'Open Orchestration · {count} subagents/background tasks running', { count: liveRunning })
            : translateOr('orchestration.openEmpty', 'Open Orchestration (no data for this turn yet)'),
        className: 'agy-btn agy-orchestration-btn',
        style,
        onClick: open,
      },
      h('span', { style: { color: liveRunning > 0 ? EXECUTOR : 'var(--agy-text-secondary)', fontSize: '11px' } }, liveRunning > 0 ? '◐' : '◈'),
      h('span', { style: { color: 'var(--agy-text-secondary)', fontSize: '10.5px' } }, translateOr('orchestration.title', 'Orchestration')),
      liveRunning > 0 ? count(liveRunning) : null,
    )
  }
  const seats = snapshot.seats
  const live = snapshot.live
  const active = live
    ? seats.find((s) => s.role === 'executor') ?? seats.find((s) => s.role === 'planner') ?? seats[0]
    : seats[0]
  const color = active === undefined ? 'var(--agy-text-secondary)' : active.role === 'planner' ? PLANNER : active.role === 'executor' ? EXECUTOR : 'var(--agy-text-secondary)'
  const seatLabel = active === undefined ? '' : translateOr('orchestration.seat.' + active.role, LABEL[active.role] ?? 'Model')
  const title = active === undefined
    ? translateOr('orchestration.open', 'Open Orchestration')
    : translateOr(
        'orchestration.seatSummary',
        '{seat}: {model} · {calls} {callsUnit} · turn {input}→{output} tokens',
        {
          seat: seatLabel,
          model: active.model,
          calls: active.calls,
          callsUnit: active.calls === 1 ? 'call' : 'calls',
          input: active.inputTokens,
          output: active.outputTokens,
        },
      )
  // The snapshot's own subagent list and the live tracker can disagree for a
  // tick; the larger count is the one the user can act on right now.
  const running = Math.max(snapshot.subagents.filter((s) => s.running).length, liveRunning)
  return h(
    Button,
    {
      variant: 'pill',
      title,
      className: 'agy-btn agy-orchestration-btn',
      style,
      onClick: open,
    },
    h('span', { style: { color, fontSize: '11px' }, title: live ? translateOr('orchestration.turnLive', 'Turn in progress') : translateOr('orchestration.turnIdle', 'Previous turn finished') }, live ? '◐' : '◈'),
    h('span', { style: { color: 'var(--agy-text-secondary)', fontSize: '10.5px' } }, active === undefined ? translateOr('orchestration.title', 'Orchestration') : seatLabel),
    active !== undefined && active.short !== ''
      ? h('span', { style: { color, fontWeight: 700, fontSize: '10.5px' } }, active.short)
      : null,
    running > 0 ? count(running) : null,
  )
}
