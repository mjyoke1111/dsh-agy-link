import { MIRROR_TOOL_RELOAD_NOTICE } from '../../common/mirror-error.ts';
import { isError, isSettled, isTransientMirrorToolNotFound, parseArgs } from './args.ts';
import { mirrorCardModel } from './card-model.ts';
import { CardBody, renderCollapsibleToolRow } from './card-bodies.ts';
import { cls, diffStat, displaySummary, displayTitle, previewLine, tr } from './format.ts';
import { toolIconFor } from './icons.ts';
import { hx, react } from './runtime.ts';
import { subscribeToolSeats, toolSeatFor } from '../orchestration/seats.ts';
import { useToggle } from './toggle.ts';
import type { AgyToolViewProps, CardBadge } from './types.ts';

const BADGE_BASE = { display: 'inline-flex', alignItems: 'center', height: '15px', padding: '0 5px', borderRadius: '7px', fontSize: '9.5px', fontWeight: 700, lineHeight: '15px', flexShrink: 0, whiteSpace: 'nowrap' };
const BADGE_STYLES = {
	ok: { ...BADGE_BASE, color: '#10b981', border: '1px solid #10b981' },
	warn: { ...BADGE_BASE, color: '#f59e0b', border: '1px solid #f59e0b' },
	accent: { ...BADGE_BASE, color: '#3b82f6', border: '1px solid #3b82f6' },
	neutral: { ...BADGE_BASE, color: '#94a3b8', border: '1px solid #94a3b8' },
} as const;
const SEAT_PLANNER_STYLE = { ...BADGE_BASE, letterSpacing: '0.02em', color: '#8b5cf6', border: '1px solid #8b5cf6', opacity: 0.9 };
const SEAT_EXECUTOR_STYLE = { ...BADGE_BASE, letterSpacing: '0.02em', color: '#10b981', border: '1px solid #10b981', opacity: 0.9 };
const SEAT_WRAP_STYLE = { marginLeft: 'auto', display: 'inline-flex' };

function badgeNodes(badges: readonly CardBadge[] | undefined): unknown[] {
	if (!badges?.length) return [];
	return badges.map((b, i) => hx('span', { key: 'badge-' + i, className: 'agy-tv-badge', style: BADGE_STYLES[b.tone ?? 'neutral'] }, b.label));
}

function useSeat(run: string, step: number): ReturnType<typeof toolSeatFor> {
	const R2 = react();
	const [, setTick] = R2.useState<number>(0);
	R2.useEffect?.(() => {
		if (run === '') return undefined;
		const unsub = subscribeToolSeats(() => setTick((n) => n + 1), run);
		toolSeatFor(run, step);
		return unsub;
	}, [run]);
	return toolSeatFor(run, step);
}

export function AgyMirrorToolView(props: AgyToolViewProps): unknown {
	const { block, cwd, home, openFile, inspect, t, callId } = props;
	const settle = isSettled(block);
	const transientMiss = isTransientMirrorToolNotFound(block);
	const err = !transientMiss && isError(block);
	const baseModel = mirrorCardModel(block, cwd, home);
	const model = transientMiss ? { ...baseModel, output: tr(t, 'tv.mirrorReloadSkipped', MIRROR_TOOL_RELOAD_NOTICE) } : baseModel;
	const cardKey = callId ? `call:${callId}` : `${model.kind}:${model.tool ?? ''}:${model.title}:${model.path ?? model.command ?? ''}`;
	const [open, setOpen] = useToggle(model.kind === 'checklist', cardKey);
	const args = parseArgs(block);
	const suppressChecklist = baseModel.kind === 'checklist' && !err;
	const seat = useSeat(!suppressChecklist && typeof args?.run === 'string' ? args.run : '', !suppressChecklist && typeof args?.step === 'number' ? args.step : -1);
	if (suppressChecklist) return null;

	const summary = displaySummary(model, cwd, home, t);
	const stat = diffStat(model);
	const preview = !open && model.kind !== 'diff' ? previewLine(model, cwd, home) : undefined;
	const hasFileLink = (model.kind === 'diff' || model.kind === 'read') && model.path && openFile !== undefined;
	const summaryNode = hasFileLink
		? hx('button', {
			type: 'button', className: 'agy-tv-file-link', title: model.path,
			onClick: (e: { stopPropagation: () => void }) => {
				e.stopPropagation();
				if (model.location?.line !== undefined) openFile(model.path!, { line: model.location.line });
				else openFile(model.path!);
			},
		}, summary)
		: hx('span', { className: cls('agy-tv-summary', err && 'agy-tv-summary-err'), title: summary }, summary);
	const seatBadge = !seat || seat.seat === 'unknown' ? null : hx('span', {
		className: 'agy-tv-seat',
		title: (seat.seat === 'planner' ? 'planner' : 'executor') + (seat.model !== undefined ? ' · ' + seat.model : ''),
		style: seat.seat === 'planner' ? SEAT_PLANNER_STYLE : SEAT_EXECUTOR_STYLE,
	}, seat.seat === 'planner' ? 'PLN' : 'EXE');

	return renderCollapsibleToolRow({
		open, setOpen, state: !settle ? 'run' : err ? 'err' : 'ok', kind: model.kind,
		idleIcon: toolIconFor(model.kind, 14), title: displayTitle(model, t), summaryNode, inspect, t,
		tail: [
			...(stat !== null ? [hx('span', { key: 'stat', className: 'agy-tv-diff-stat' }, stat)] : []),
			...badgeNodes(model.badges),
			...(seatBadge !== null ? [hx('span', { key: 'seat', style: SEAT_WRAP_STYLE }, seatBadge)] : []),
			...(preview !== undefined ? [hx('span', { key: 'prev', className: 'agy-tv-preview', title: preview }, preview)] : []),
		],
		body: hx(CardBody, { model, openFile, cwd, home, inspect, t }),
	});
}
