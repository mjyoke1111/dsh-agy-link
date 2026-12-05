import { formatChecklistMarkdown } from '../../common/checklist.ts';
import {
	IconBrowseOutline16, IconCheckOutline14, IconChecklist16, IconChevronDownOutline14, IconCodeOutline16,
	IconCopyOutline16, IconEditOutline16, IconImageOutline16, IconInspectOutline12, IconQuestionOutline16,
	IconSearchOutline16, toolIconFor,
} from './icons.ts';
import { clip, cls, diffStat, displaySummary, relativize, tr, trimTrailingBlankLines, type Translate } from './format.ts';
import { hx, react } from './runtime.ts';
import type { MirrorCardModel } from './types.ts';
import { ChecklistCardBody } from './checklist-card.ts';
import { ExtendedCardBody } from './extended-cards.ts';
import { ImageCardBody } from './image-card.ts';
import { QuestionCardBody } from './question-card.ts';

const DIFF_MAX_LINES = 400;
const DIFF_MORE_STYLE = { color: 'var(--dsw-alias-label-tertiary)' };
const FLEX_1_STYLE = { flex: 1 };
const INSPECT_WRAP_STYLE = { padding: '4px 8px 6px' };

export function CopyButton({ text, labels, t }: { text: string; labels?: readonly [string, string]; t?: Translate }): unknown {
	const [copied, setCopied] = react().useState(false);
	const copyLabel = labels?.[0] ?? tr(t, 'code.copy', 'Copy');
	const copiedLabel = labels?.[1] ?? tr(t, 'code.copied', 'Copied');
	const onCopy = (e: { stopPropagation: () => void }) => {
		e.stopPropagation();
		navigator?.clipboard?.writeText(text).then(() => {
			setCopied(true);
			setTimeout(() => setCopied(false), 1500);
		}).catch(() => setCopied(false));
	};
	return hx('button', { type: 'button', className: 'agy-tv-copy-btn', onClick: onCopy, title: copied ? copiedLabel : copyLabel },
		copied ? IconCheckOutline14(11) : IconCopyOutline16(11),
		hx('span', null, copied ? copiedLabel : copyLabel));
}

function appendDiffSide(rows: unknown[], text: string, rowCls: string, marker: string, prefix: string, t?: Translate): void {
	if (text === '') return;
	let start = 0, i = 0;
	while (start <= text.length) {
		const nl = text.indexOf('\n', start);
		if (i < DIFF_MAX_LINES) {
			const line = nl === -1 ? text.slice(start) : text.slice(start, nl);
			rows.push(hx('div', { key: prefix + i, className: rowCls },
				hx('span', { className: 'agy-tv-diff-marker' }, marker),
				hx('span', { style: FLEX_1_STYLE }, line === '' ? ' ' : line)));
			i++;
			if (nl === -1) return;
			start = nl + 1;
		} else {
			let rem = 1;
			for (let p = nl; p !== -1; p = text.indexOf('\n', p + 1)) rem++;
			rows.push(hx('div', { key: prefix + 'more', className: 'agy-tv-diff-line', style: DIFF_MORE_STYLE },
				tr(t, 'tv.diffMore', '… {count} more lines not rendered', { count: rem })));
			return;
		}
	}
}

export function DiffBody({ model, t }: { model: MirrorCardModel; openFile?: (p: string, o?: unknown) => void; cwd?: string; home?: string; t?: Translate }): unknown {
	const rows: unknown[] = [];
	appendDiffSide(rows, model.oldText ?? '', 'agy-tv-diff-line agy-tv-diff-del', '-', 'del-', t);
	appendDiffSide(rows, model.newText ?? '', 'agy-tv-diff-line agy-tv-diff-add', '+', 'add-', t);
	if (rows.length === 0) {
		rows.push(hx('div', { key: 'empty', className: 'agy-tv-diff-line', style: DIFF_MORE_STYLE }, tr(t, 'tv.noChanges', '(no textual changes)')));
	}
	return hx('div', { className: 'agy-tv-diff-list' }, ...rows);
}

export function cardShell(headerLeft: unknown[], copyNode: unknown, content: unknown, inspectNode: unknown): unknown {
	return hx('div', { className: 'agy-tv-card' },
		hx('div', { className: 'agy-tv-card-header' }, hx('div', { className: 'agy-tv-card-header-left' }, ...headerLeft), copyNode),
		content,
		inspectNode);
}

export function inspectButton(inspect: (() => void) | undefined, label: string): unknown {
	return inspect === undefined ? null : hx('div', { key: 'ins', style: INSPECT_WRAP_STYLE },
		hx('button', { type: 'button', className: 'agy-tv-inspect-btn', onClick: inspect }, IconInspectOutline12(12), label));
}

export function renderCollapsibleToolRow(opts: {
	open: boolean; setOpen: () => void; state: 'ok' | 'err' | 'run'; kind: string;
	idleIcon: unknown; title: string; summaryNode: unknown; tail?: unknown[];
	inspect?: () => void; t?: Translate; body: unknown;
}): unknown {
	const { open, setOpen, state, kind, idleIcon, title, summaryNode, tail = [], inspect, t, body } = opts;
	const leading = open
		? hx('span', { className: 'agy-tv-chevron-open' }, IconChevronDownOutline14(14))
		: hx('span', { className: 'agy-tv-leading' },
			hx('span', { className: 'agy-tv-icon-idle' }, idleIcon),
			hx('span', { className: 'agy-tv-chevron-hover' }, IconChevronDownOutline14(14)));
	const hint = inspect !== undefined
		? (open ? tr(t, 'tv.hint.collapseInspect', 'Click to collapse · right-click to inspect') : tr(t, 'tv.hint.expandInspect', 'Click to expand · right-click to inspect'))
		: (open ? tr(t, 'tv.hint.collapse', 'Click to collapse') : tr(t, 'tv.hint.expand', 'Click to expand'));
	const header = hx('div', {
		className: 'agy-tv-row', role: 'button', tabIndex: 0, 'aria-expanded': open, title: hint,
		onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation(); setOpen(); },
		onKeyDown: (e: { key: string; preventDefault: () => void }) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(); } },
		onContextMenu: inspect !== undefined ? (e: { preventDefault: () => void }) => { e.preventDefault(); inspect(); } : undefined,
	}, leading, hx('span', { className: 'agy-tv-title' }, title), hx('span', { className: 'agy-tv-sep', 'aria-hidden': true }), summaryNode, ...tail);
	return hx('div', { className: cls('agy-tv-root', open && 'agy-tv-open'), 'data-state': state, 'data-kind': kind },
		header, ...(open ? [hx('div', { key: 'wrap', className: 'agy-tv-body-wrap' }, body)] : []));
}

function bodyWith(model: MirrorCardModel, text: string): unknown {
	const images = model.images;
	const pre = hx('pre', { className: 'agy-tv-card-content' }, text);
	if (!images || images.length === 0) return pre;
	return hx('div', null,
		hx('div', { className: 'agy-tv-card-images' }, ...images.map((src, i) => hx('img', { key: 'img-' + i, className: 'agy-tv-card-image', src, alt: '', loading: 'lazy' }))),
		pre);
}

function titledCard(icon: unknown, label: string, copyNode: unknown, content: unknown, inspectNode: unknown): unknown {
	return cardShell([icon, hx('span', { className: 'agy-tv-card-path' }, label)], copyNode, content, inspectNode);
}

export function CardBody({ model, openFile, cwd, home, inspect, t }: {
	model: MirrorCardModel; openFile?: (p: string, o?: unknown) => void; cwd?: string; home?: string; inspect?: () => void; t?: Translate;
}): unknown {
	const ins = inspectButton(inspect, tr(t, 'code.inspect', 'Inspect'));
	const hasOut = model.output !== undefined && model.output !== '';
	const textBody = (emptyKey: string, emptyFb: string) => bodyWith(model, clip(hasOut ? trimTrailingBlankLines(model.output!) : tr(t, emptyKey, emptyFb), 16000));
	switch (model.kind) {
		case 'terminal':
			return cardShell([
				hx('span', { className: 'agy-tv-prompt-glyph' }, '❯'),
				...(model.cwd ? [hx('span', { key: 'cwd', className: 'agy-tv-card-cwd' }, model.cwd)] : []),
				hx('span', { className: 'agy-tv-card-cmd', title: model.command }, model.command ?? ''),
			], hx(CopyButton, { text: hasOut ? model.output! : (model.command ?? ''), t }), textBody('tv.noOutput', '(no output)'), ins);
		case 'diff': {
			const stat = diffStat(model);
			return cardShell([
				IconEditOutline16(13),
				hx('span', { className: 'agy-tv-card-path' }, relativize(model.path ?? 'file', cwd, home)),
				...(stat ? [hx('span', { key: 's', className: 'agy-tv-diff-stat' }, stat)] : []),
			], hx(CopyButton, { text: model.newText ?? '' }), hx(DiffBody, { model, openFile, cwd, home, t }), ins);
		}
		case 'read':
			return titledCard(IconBrowseOutline16(13), relativize(model.path ?? 'file', cwd, home), hx(CopyButton, { text: model.output ?? '', t }), textBody('tv.noOutput', '(no output)'), ins);
		case 'search':
			return titledCard(IconSearchOutline16(13), model.title, hx(CopyButton, { text: model.output ?? '', t }), textBody('tv.noMatches', '(no matches)'), ins);
		case 'list':
			return titledCard(IconBrowseOutline16(13), model.title, hx(CopyButton, { text: model.output ?? '', t }), textBody('tv.emptyDir', '(empty directory)'), ins);
		case 'question':
			return titledCard(IconQuestionOutline16(13), model.title, hx(CopyButton, { text: model.output ?? (model.raw ?? '') }), hx(QuestionCardBody, { model }), ins);
		case 'image':
			return titledCard(IconImageOutline16(13), model.imageName || 'Image', hx(CopyButton, { text: model.prompt || (model.raw ?? '') }), hx(ImageCardBody, { model }), ins);
		case 'checklist': {
			const steps = model.checklist ?? [];
			return titledCard(IconChecklist16(13), displaySummary(model, cwd, home, t),
				hx(CopyButton, { text: steps.length > 0 ? formatChecklistMarkdown(steps) : (model.output ?? model.raw ?? ''), t }),
				hx(ChecklistCardBody, { model, t }), ins);
		}
		case 'focus': case 'swarm': case 'workflow': case 'schedule': case 'task': case 'subagent': case 'browser':
			return titledCard(toolIconFor(model.kind, 13), model.title,
				hx(CopyButton, { text: hasOut ? model.output! : (model.brief ?? model.raw ?? ''), t }),
				hx(ExtendedCardBody, { model, t }), ins);
		default: {
			const rawBody = hasOut ? trimTrailingBlankLines(model.output!) : (model.raw ? clip(model.raw, 4000) : tr(t, 'tv.noDetail', '(no detail)'));
			return titledCard(IconCodeOutline16(13), model.server ? `${model.server}: ${model.tool}` : (model.title || model.tool || 'Tool'),
				hx(CopyButton, { text: hasOut ? model.output! : (model.raw ?? ''), t }), bodyWith(model, clip(rawBody, 16000)), ins);
		}
	}
}
