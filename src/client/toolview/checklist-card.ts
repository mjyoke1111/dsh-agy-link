import type { ChecklistStepItem, ChecklistStepStatus } from '../../common/checklist.ts';
import { translateOr } from '../i18n-bridge.ts';
import { ensureExtendedToolStyles } from './extended-styles.ts';
import { tr, type Translate } from './format.ts';
import { hx } from './runtime.ts';
import type { MirrorCardModel } from './types.ts';

const SVG_PROPS = {
	width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
	strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
	style: { display: 'block', flexShrink: 0 }, 'aria-hidden': true,
};
const OUTER_CIRCLE = { cx: 8, cy: 8, r: 6 };
const PROGRESS_DOT = { cx: 8, cy: 8, r: 2.3, fill: 'currentColor', stroke: 'none' };
const STATUS_PATHS: Partial<Record<ChecklistStepStatus, { d: string }>> = {
	done: { d: 'M5.4 8.2l1.8 1.8 3.5-3.7' },
	skipped: { d: 'M5.5 8h5' },
	failed: { d: 'M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4' },
};

function stepStatusIcon(status: ChecklistStepStatus): unknown {
	const inner = status === 'in_progress'
		? hx('circle', PROGRESS_DOT)
		: (STATUS_PATHS[status] ? hx('path', STATUS_PATHS[status]) : null);
	return inner ? hx('svg', SVG_PROPS, hx('circle', OUTER_CIRCLE), inner) : hx('svg', SVG_PROPS, hx('circle', OUTER_CIRCLE));
}

export function ChecklistCardBody({ model, t }: { model: MirrorCardModel; t?: Translate }): unknown {
	ensureExtendedToolStyles();
	const steps: readonly ChecklistStepItem[] = model.checklist ?? [];
	const badges = model.badges ?? [];
	if (steps.length === 0) {
		const fallback = model.output || (t ? tr(t, 'tv.noDetail', '(no detail)') : translateOr('tv.noDetail', '(no detail)'));
		return hx('div', { className: 'agy-tv-checklist-wrap' }, hx('div', { className: 'agy-tv-checklist-empty' }, fallback));
	}
	return hx('div', { className: 'agy-tv-checklist-wrap' },
		badges.length > 1 ? hx('div', { className: 'agy-tv-ext-badges' },
			...badges.map((b, i) => hx('span', { key: 'cb-' + i, className: 'agy-tv-ext-badge', 'data-tone': b.tone ?? 'neutral' }, b.label))) : null,
		hx('div', { className: 'agy-tv-checklist-list', role: 'list' },
			...steps.map((step, i) => hx('div', { key: 'cs-' + i, className: 'agy-tv-checklist-row', 'data-status': step.status, role: 'listitem' },
				hx('span', { className: 'agy-tv-checklist-icon' }, stepStatusIcon(step.status)),
				hx('span', { className: 'agy-tv-checklist-title' }, step.title)))));
}
