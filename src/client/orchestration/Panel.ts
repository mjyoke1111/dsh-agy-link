import { translateOr } from '../i18n-bridge.ts'
import { renderInline, renderMarkdown } from '../markdown.ts'
import { h, useEffect, useState } from '../react.ts'
import { useOrchestration } from './data.ts'
import { contextPercent, formatDuration, formatTokens } from './format.ts'
import type {
  BackgroundTaskItem, OrchestrationContext, OrchestrationSeat, OrchestrationSnapshot,
  OrchestrationStep, OrchestrationTodo, SeatRole, SubagentItem,
} from './types.ts'

const TEXT = 'var(--agy-text-primary)', MUTED = 'var(--agy-text-secondary)', CARD = 'var(--agy-bg-card)', BORDER = 'var(--agy-border-card)'
const PLANNER = '#8b5cf6', EXECUTOR = '#10b981', LINE_SPLIT = /\r?\n/
const ROLE_LABEL: Record<SeatRole, string> = { planner: 'planner', executor: 'executor', unknown: 'seat' }
const ROLE_COLOR: Record<SeatRole, string> = { planner: PLANNER, executor: EXECUTOR, unknown: MUTED }
const TODO_GLYPH: Record<OrchestrationTodo['state'], { glyph: string; color: string }> = {
  done: { glyph: '✓', color: EXECUTOR }, in_progress: { glyph: '▶', color: PLANNER }, pending: { glyph: '○', color: MUTED },
}

const ST_SECTION = { display: 'flex', flexDirection: 'column', gap: '6px', padding: '10px 12px', borderBottom: '1px solid ' + BORDER }
const ST_SEC_HEAD = { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px', letterSpacing: '0.06em', textTransform: 'uppercase', color: MUTED }
const ST_BOLD = { fontWeight: 600 }, ST_AUTO = { marginLeft: 'auto' }, ST_COUNT = { fontSize: '10px' }
const ST_CHIP_BASE = { display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '0 6px', height: '16px', borderRadius: '8px', fontSize: '10px', fontWeight: 600, lineHeight: '16px', whiteSpace: 'nowrap' }
const ST_SEAT_BASE = { display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 8px', borderRadius: '6px', background: CARD, border: '1px solid ' + BORDER }
const ST_SEAT_NAME = { color: TEXT, fontSize: '12px', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
const ST_SEAT_META = { marginLeft: 'auto', display: 'flex', gap: '8px', fontSize: '11px', color: MUTED, whiteSpace: 'nowrap' }
const ST_TODO_BASE = { display: 'flex', gap: '6px', fontSize: '12px', alignItems: 'baseline' }
const ST_SUB_ROW = { display: 'flex', gap: '6px', fontSize: '12px', alignItems: 'baseline', color: TEXT }
const ST_ELLIPSIS = { color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }
const ST_DUR = { color: MUTED, whiteSpace: 'nowrap', fontSize: '11px' }
const ST_STEP_BASE = { display: 'flex', gap: '6px', alignItems: 'baseline', fontSize: '12px', padding: '2px 0' }
const ST_MONO = { fontFamily: 'ui-monospace, monospace', fontSize: '11px', whiteSpace: 'nowrap' }
const ST_BG_WRAP = { display: 'flex', flexDirection: 'column', gap: '2px', padding: '2px 0' }
const ST_BG_HEAD = { display: 'flex', alignItems: 'baseline', gap: '6px', fontSize: '12px' }
const ST_BG_PRE = { fontFamily: 'ui-monospace, monospace', fontSize: '11px', color: MUTED, whiteSpace: 'pre', overflowX: 'auto', lineHeight: 1.45, maxHeight: '132px' }
const ST_COL4 = { display: 'flex', flexDirection: 'column', gap: '4px' }
const ST_CTX_ROW = { display: 'flex', alignItems: 'baseline', gap: '6px', fontSize: '11px', color: MUTED }
const ST_CTX_TOP = { display: 'flex', alignItems: 'baseline', gap: '6px', fontSize: '12px', color: TEXT }
const ST_TRACK = { height: '4px', borderRadius: '2px', background: BORDER, overflow: 'hidden' }
const ST_PLAN_BASE = { padding: '6px 8px', borderRadius: '6px', background: CARD, border: '1px solid ' + BORDER, overflow: 'auto' }
const ST_PLAN_BTN = { alignSelf: 'flex-start', border: 'none', background: 'transparent', color: MUTED, fontSize: '11px', cursor: 'pointer', padding: 0 }
const ST_MSG = { color: MUTED, fontSize: '12px', padding: '16px 12px', lineHeight: 1.6 }
const ST_HEADER = { display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 12px', borderBottom: '1px solid ' + BORDER }
const ST_TITLE = { color: TEXT, fontSize: '13px', fontWeight: 600 }
const ST_HDR_RIGHT = { marginLeft: 'auto', color: MUTED, fontSize: '11px', display: 'flex', gap: '8px' }
const ST_PANEL = { display: 'flex', flexDirection: 'column', height: '100%', overflowY: 'auto', fontFamily: 'var(--agy-font-family, inherit)' }
const ST_USAGE_ROW = { display: 'flex', flexWrap: 'wrap', gap: '10px', fontSize: '11px', color: MUTED }
const ST_TAB_TITLE = { display: 'inline-flex', alignItems: 'center', gap: '6px' }
const ST_MUTED11 = { fontSize: '11px', color: MUTED }
const ST_MUTED12 = { color: MUTED, fontSize: '12px', lineHeight: 1.6 }

const badge = (text: string) => h('span', { style: ST_COUNT }, text)
const section = (title: string, extra: unknown, children: unknown[]) => h('section', { style: ST_SECTION },
  h('div', { style: ST_SEC_HEAD }, h('span', { style: ST_BOLD }, title), extra != null ? h('span', { style: ST_AUTO }, extra) : null),
  ...children)
const chip = (text: string, color: string, filled = false) => h('span', {
  style: { ...ST_CHIP_BASE, color: filled ? '#fff' : color, background: filled ? color : 'transparent', border: '1px solid ' + color, opacity: filled ? 1 : 0.9 },
  title: text,
}, text)

const seatRow = (seat: OrchestrationSeat) => {
  const color = ROLE_COLOR[seat.role]
  return h('div', { style: { ...ST_SEAT_BASE, borderLeft: '3px solid ' + color } },
    chip(ROLE_LABEL[seat.role], color, true),
    h('span', { style: ST_SEAT_NAME, title: seat.model }, seat.short || seat.model || '—'),
    h('span', { style: ST_SEAT_META },
      h('span', { title: 'calls this turn' }, seat.calls + '×'),
      h('span', { title: 'last prompt tokens (cache read)' }, formatTokens(seat.contextTokens) + (seat.cacheReadTokens !== undefined ? ` (${formatTokens(seat.cacheReadTokens)} cache)` : '')),
      h('span', { title: translateOr('orchestration.turnTokensTip', 'cumulative tokens this turn (input ↑ / output ↓), not current context usage') }, `↑${formatTokens(seat.inputTokens)} ↓${formatTokens(seat.outputTokens)}`),
    ))
}

const todoRow = (todo: OrchestrationTodo) => {
  const { glyph, color } = TODO_GLYPH[todo.state]
  return h('div', { style: { ...ST_TODO_BASE, color: todo.state === 'done' ? MUTED : TEXT } },
    h('span', { style: { color, width: '12px', flex: '0 0 12px' } }, glyph),
    h('span', { style: { textDecoration: todo.state === 'done' ? 'line-through' : 'none', minWidth: 0 } }, renderInline(todo.text)))
}

const subagentRow = (item: SubagentItem, now: number) => h('div', { style: ST_SUB_ROW },
  h('span', { style: { color: item.running ? EXECUTOR : MUTED, width: '12px', flex: '0 0 12px' }, title: item.running ? 'running' : (item.state ?? 'done') }, item.running ? '●' : '○'),
  h('span', { style: ST_BOLD }, item.role || item.typeName || 'subagent'),
  h('span', { style: ST_ELLIPSIS, title: item.lastAction }, item.lastAction),
  h('span', { style: ST_DUR }, formatDuration(Math.max(0, (item.running ? now : item.lastAt) - item.startedAt))))

const stepRow = (step: OrchestrationStep, now: number, last: boolean) => {
  const active = step.state === 'ACTIVE', failed = step.state === 'ERROR'
  const end = step.endedAt ?? (active ? now : undefined)
  return h('div', { style: { ...ST_STEP_BASE, borderBottom: last ? 'none' : '1px dashed ' + BORDER, opacity: step.state === 'CANCELED' ? 0.5 : 1 } },
    h('span', { style: { color: ROLE_COLOR[step.seat], width: '6px', flex: '0 0 6px' }, title: ROLE_LABEL[step.seat] + (step.model ? ' · ' + step.model : '') }, active ? '◐' : failed ? '✕' : '•'),
    h('span', { style: { ...ST_MONO, color: failed ? '#ef4444' : TEXT } }, step.tool),
    h('span', { style: ST_ELLIPSIS, title: step.brief }, step.brief),
    end === undefined ? null : h('span', { style: ST_DUR }, formatDuration(end - step.startedAt)))
}

const backgroundRow = (task: BackgroundTaskItem) => h('div', { style: ST_BG_WRAP },
  h('div', { style: ST_BG_HEAD },
    h('span', { style: { color: MUTED } }, '⌁'),
    h('span', { style: { ...ST_MONO, color: TEXT } }, task.taskId),
    task.skipped > 0 ? h('span', { style: { fontSize: '10px', color: MUTED } }, translateOr('orchestration.skippedLines', task.skipped === 1 ? '({count} line skipped)' : '({count} lines skipped)', { count: task.skipped })) : null,
    h('span', { style: { marginLeft: 'auto', fontSize: '10px', color: MUTED } }, translateOr('orchestration.lineCount', task.lines.length === 1 ? '{count} line' : '{count} lines', { count: task.lines.length })),
  ),
  h('div', { style: ST_BG_PRE }, task.lines.slice(-6).join('\n')))

const contextBar = (context: OrchestrationContext, seats: OrchestrationSeat[]) => {
  const pct = contextPercent(context.used, context.size)
  const hot = pct !== undefined && pct >= 80
  const owner = context.seat === 'planner' ? translateOr('orchestration.lastPlannerCall', 'Last planner call')
    : context.seat === 'executor' ? translateOr('orchestration.lastExecutorCall', 'Last executor call')
    : translateOr('orchestration.lastInternalCall', 'Last internal call')
  const rows = seats.filter((s) => s.contextTokens !== undefined && s.contextTokens > 0).map((s) => h('div', { style: ST_CTX_ROW },
    h('span', { style: { color: ROLE_COLOR[s.role], fontWeight: 600 } }, ROLE_LABEL[s.role]),
    h('span', null, formatTokens(s.contextTokens) + (s.cacheReadTokens ? ` (${formatTokens(s.cacheReadTokens)} ${translateOr('orchestration.cacheHit', 'cache')})` : '')),
    h('span', { style: ST_AUTO }, s.short)))
  return h('div', { style: ST_COL4 },
    h('div', { style: ST_CTX_TOP },
      h('span', null, `${formatTokens(context.used)} / ${formatTokens(context.size)}`),
      pct === undefined ? null : h('span', { style: { color: hot ? '#f59e0b' : MUTED } }, pct.toFixed(0) + '%'),
      h('span', { style: { ...ST_AUTO, ...ST_MUTED11 } }, 'agy usage_update')),
    h('div', { style: ST_TRACK }, h('div', { style: { width: (pct ?? 0) + '%', height: '100%', background: hot ? '#f59e0b' : EXECUTOR } })),
    h('div', { style: ST_MUTED11 }, owner), ...rows)
}

function PlanText({ plan }: { plan: string }): unknown {
  const [open, setOpen] = useState(false)
  const lines = plan.split(LINE_SPLIT)
  return h('div', { style: ST_COL4 },
    h('div', { style: { ...ST_PLAN_BASE, maxHeight: open ? '440px' : '72px' } }, renderMarkdown(plan)),
    lines.length > 3 ? h('button', { type: 'button', onClick: () => setOpen((v) => !v), style: ST_PLAN_BTN },
      open ? translateOr('orchestration.collapsePlan', 'Collapse plan') : translateOr('orchestration.expandPlan', 'Show full plan ({count} lines)', { count: lines.length })) : null)
}

export interface OrchestrationPanelProps { sessionId?: string; t?: (key: string, params?: Record<string, unknown>) => string }

export function OrchestrationUnavailable(props: { onRetry?: () => void } = {}): unknown {
  return h('div', { style: ST_MSG },
    translateOr('orchestration.unavailableTitle', 'Failed to load orchestration state: the running DSH host does not expose the /plugins/agy-link/orchestration route.'),
    h('br'),
    translateOr('orchestration.unavailableHint', 'This usually means the plugin was updated while the DSH host process is still running an older build (newer frontend, older host). Restart DSH or reload the plugin and reopen this page.'),
    props.onRetry === undefined ? null : h('div', { style: { marginTop: '10px' } },
      h('button', { type: 'button', className: 'agy-btn', style: { fontSize: '11px', padding: '2px 10px', cursor: 'pointer' }, onClick: props.onRetry }, translateOr('orchestration.retry', 'Retry'))))
}

export function OrchestrationPanel(props: OrchestrationPanelProps): unknown {
  const { snapshot: snap, loaded, unavailable, refresh } = useOrchestration(typeof props.sessionId === 'string' ? props.sessionId : '')
  const [now, setNow] = useState(Date.now())
  const live = snap?.live === true
  useEffect(() => {
    if (!live) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [live])
  if (!loaded) {
    if (unavailable) return OrchestrationUnavailable({ onRetry: refresh })
    return h('div', { style: { color: MUTED, fontSize: '12px', padding: '16px 12px' } }, translateOr('orchestration.loading', 'Loading orchestration state…'))
  }
  if (snap === null) {
    return h('div', { style: ST_MSG },
      translateOr('orchestration.emptyTitle', 'No orchestration data for this turn yet.'), h('br'),
      translateOr('orchestration.emptyHint', 'Start a turn with an Antigravity Orchestrator model to view planner/executor seats, plan, checklist, and step stream here.'))
  }
  const steps = snap.steps, running = steps.filter((s) => s.state === 'ACTIVE')
  const subsRunning = snap.subagents.filter((s) => s.running).length
  return h('div', { style: ST_PANEL },
    h('div', { style: ST_HEADER },
      h('span', { style: { color: live ? EXECUTOR : MUTED, fontSize: '12px' }, title: live ? 'turn streaming' : 'idle' }, live ? '●' : '○'),
      h('span', { style: ST_TITLE }, translateOr('orchestration.title', 'Orchestration')),
      snap.mode !== undefined ? chip(snap.mode, PLANNER) : null,
      snap.title !== undefined ? h('span', { style: { color: MUTED, fontSize: '11px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, snap.title) : null,
      h('span', { style: ST_HDR_RIGHT },
        running.length > 0 ? h('span', { style: { color: PLANNER } }, translateOr('orchestration.runningCount', '{count} running', { count: running.length })) : null,
        subsRunning > 0 ? h('span', null, translateOr('orchestration.subagentsCount', subsRunning === 1 ? '{count} subagent' : '{count} subagents', { count: subsRunning })) : null)),
    snap.seats.length > 0
      ? section(translateOr('orchestration.sectionSeats', 'Seats'), badge(String(snap.seats.length)), snap.seats.map(seatRow))
      : section(translateOr('orchestration.sectionSeats', 'Seats'), undefined, [h('div', { style: ST_MUTED12 }, translateOr('orchestration.singleModelHint', 'Single-model session (Orchestrator not enabled), so there is no seat switching.'))]),
    snap.plan !== undefined ? section(translateOr('orchestration.sectionPlan', 'Plan'), undefined, [h(PlanText, { plan: snap.plan.text })]) : null,
    snap.todos.length > 0 ? section(translateOr('orchestration.sectionTodos', 'Checklist'), badge(`${snap.todos.filter((x) => x.state === 'done').length}/${snap.todos.length}`), snap.todos.map(todoRow)) : null,
    snap.subagents.length > 0 ? section(translateOr('orchestration.sectionSubagents', 'Subagents'), badge(String(snap.subagents.length)), snap.subagents.map((s) => subagentRow(s, now))) : null,
    snap.background.length > 0 ? section(translateOr('orchestration.sectionBackground', 'Background Tasks'), badge(String(snap.background.length)), snap.background.map(backgroundRow)) : null,
    steps.length > 0 ? section(translateOr('orchestration.sectionSteps', 'Steps'), badge(String(steps.length)), steps.map((s, i) => stepRow(s, now, i === steps.length - 1))) : null,
    section(translateOr('orchestration.sectionUsage', 'Turn Usage'), undefined, [
      contextBar(snap.context, snap.seats),
      h('div', { style: ST_USAGE_ROW }, ...snap.seats.map((s) => h('span', { style: { color: ROLE_COLOR[s.role] } }, `${ROLE_LABEL[s.role]} ↑${formatTokens(s.inputTokens)} ↓${formatTokens(s.outputTokens)}`))),
    ]))
}

export function OrchestrationTabTitle(): unknown {
  return h('span', { style: ST_TAB_TITLE }, h('span', { style: { color: PLANNER } }, '◈'), h('span', null, translateOr('orchestration.title', 'Orchestration')))
}
