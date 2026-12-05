import { translateOr } from '../i18n-bridge.ts';
import { useOrchestration } from '../orchestration/data.ts';
import { canOpenOrchestrationTab, openOrchestrationTab } from '../orchestration/tab.ts';
import { h } from '../react.ts';
import { isUiVisible, useAgyStatus } from '../status.ts';
import { Button } from '../ui/Button.ts';

const LABEL: Record<string, string> = { planner: 'Planner', executor: 'Executor', unknown: 'Model' };
const PILL_STYLE = { padding: '2px 8px', fontSize: '11px', gap: '4px' } as const;
const COUNT_STYLE = { color: '#10b981', fontSize: '10.5px', fontWeight: 700 } as const;
const SEC_STYLE = { color: 'var(--agy-text-secondary)', fontSize: '10.5px' } as const;
const GLYPH = { planner: { color: '#8b5cf6', fontSize: '11px' }, executor: { color: '#10b981', fontSize: '11px' }, other: { color: 'var(--agy-text-secondary)', fontSize: '11px' } } as const;
const SHORT = { planner: { color: '#8b5cf6', fontWeight: 700, fontSize: '10.5px' }, executor: { color: '#10b981', fontWeight: 700, fontSize: '10.5px' }, other: { color: 'var(--agy-text-secondary)', fontWeight: 700, fontSize: '10.5px' } } as const;

export interface OrchestrationButtonProps { t: (key: string, vars?: Record<string, string | number>) => string; sessionId?: string; liveRunning?: number; }

const openTab = (): void => { openOrchestrationTab(); };
const countNode = (n: number): unknown => (n > 0 ? h('span', { style: COUNT_STYLE }, String(n)) : null);
const roleKey = (role?: string): keyof typeof GLYPH => (role === 'planner' ? 'planner' : role === 'executor' ? 'executor' : 'other');

export function OrchestrationButton(props: OrchestrationButtonProps): unknown {
	const { status } = useAgyStatus();
	const visible = isUiVisible(status, 'showOrchestration') && canOpenOrchestrationTab(status);
	const { snapshot, unavailable } = useOrchestration(typeof props.sessionId === 'string' ? props.sessionId : '', visible);
	if (!visible) return null;
	const liveRunning = Math.max(0, Math.floor(props.liveRunning ?? 0));
	if (snapshot === null) {
		const title = unavailable ? translateOr('orchestration.openUnavailable', 'Open Orchestration (host does not provide orchestration data yet; restarting DSH may help)')
			: liveRunning > 0 ? translateOr('orchestration.openLive', liveRunning === 1 ? 'Open Orchestration · {count} subagent/background task running' : 'Open Orchestration · {count} subagents/background tasks running', { count: liveRunning })
			: translateOr('orchestration.openEmpty', 'Open Orchestration (no data for this turn yet)');
		return h(Button, { variant: 'pill', title, className: 'agy-btn agy-orchestration-btn', style: PILL_STYLE, onClick: openTab },
			h('span', { style: liveRunning > 0 ? GLYPH.executor : GLYPH.other }, liveRunning > 0 ? '◐' : '◈'),
			h('span', { style: SEC_STYLE }, translateOr('orchestration.title', 'Orchestration')), countNode(liveRunning));
	}
	const { seats, live } = snapshot;
	const active = live ? (seats.find((s) => s.role === 'executor') ?? seats.find((s) => s.role === 'planner') ?? seats[0]) : seats[0];
	const rk = roleKey(active?.role);
	const seatLabel = active ? translateOr('orchestration.seat.' + active.role, LABEL[active.role] ?? 'Model') : '';
	const title = !active ? translateOr('orchestration.open', 'Open Orchestration')
		: translateOr('orchestration.seatSummary', '{seat}: {model} · {calls} {callsUnit} · turn {input}→{output} tokens', { seat: seatLabel, model: active.model, calls: active.calls, callsUnit: active.calls === 1 ? 'call' : 'calls', input: active.inputTokens, output: active.outputTokens });
	return h(Button, { variant: 'pill', title, className: 'agy-btn agy-orchestration-btn', style: PILL_STYLE, onClick: openTab },
		h('span', { style: GLYPH[rk], title: live ? translateOr('orchestration.turnLive', 'Turn in progress') : translateOr('orchestration.turnIdle', 'Previous turn finished') }, live ? '◐' : '◈'),
		h('span', { style: SEC_STYLE }, active ? seatLabel : translateOr('orchestration.title', 'Orchestration')),
		active && active.short !== '' ? h('span', { style: SHORT[rk] }, active.short) : null,
		countNode(Math.max(snapshot.subagents.filter((s) => s.running).length, liveRunning)));
}
