import { summarizeChecklist } from '../../common/checklist.ts';
import { fillTemplate, translateOr } from '../i18n-bridge.ts';
import type { CardKind, MirrorCardModel } from './types.ts';

const LEAD_SLASH_RE = /^[/\\]+/;
const TRAILING_BLANK_RE = /[\t ]*\r?\n[\t ]*(\r?\n[\t ]*)*$/;
const SEARCH_PREFIX_RE = /^(Web search|Search)\s*/i;
const LIST_PREFIX_RE = /^List\s*(directory\s*)?/i;
const UNDERSCORE_RE = /_/g;

const KIND_TITLES: Partial<Record<CardKind, readonly [string, string]>> = {
	terminal: ['tv.command', 'Command'], read: ['tv.read', 'Read'], list: ['tv.list', 'List'],
	delete: ['tv.delete', 'Delete'], question: ['tv.question', 'Question'], image: ['tv.image', 'Image'],
	swarm: ['tv.swarm', 'Swarm'], workflow: ['tv.workflow', 'Workflow'], schedule: ['tv.schedule', 'Schedule'],
	task: ['tv.task', 'Task'], subagent: ['tv.subagent', 'Subagent'], browser: ['tv.browser', 'Browser'],
	checklist: ['tv.checklist', 'Checklist'], focus: ['tv.focus', 'Focus'],
};

export type Translate = (key: string, params?: Record<string, unknown>) => string;

export function relativize(p: string, cwd?: string, home?: string): string {
	if (cwd && p.startsWith(cwd)) {
		const rel = p.slice(cwd.length).replace(LEAD_SLASH_RE, '');
		return rel !== '' ? rel : p;
	}
	return home && p.startsWith(home) ? '~' + p.slice(home.length) : p;
}

export function clip(s: string, max: number): string {
	return s.length > max ? s.slice(0, max) + '\n… (+' + (s.length - max) + ' chars)' : s;
}

export function trimTrailingBlankLines(s: string): string {
	return s.replace(TRAILING_BLANK_RE, '\n');
}

export function firstNonBlankLine(s: string, maxLen: number): string | undefined {
	let start = 0;
	while (start < s.length) {
		const end = s.indexOf('\n', start);
		const line = (end === -1 ? s.slice(start) : s.slice(start, end)).trim();
		if (line !== '') return line.slice(0, maxLen);
		if (end === -1) break;
		start = end + 1;
	}
	return undefined;
}

function countLines(s: string): number {
	if (s === '') return 0;
	let count = 1;
	for (let i = s.indexOf('\n'); i !== -1; i = s.indexOf('\n', i + 1)) count++;
	return count;
}

export function previewLine(model: MirrorCardModel, cwd?: string, home?: string): string | undefined {
	if (model.kind === 'diff') {
		const rel = relativize(model.path ?? 'file', cwd, home);
		const display = rel.length > 40 ? '…' + rel.slice(-40) : rel;
		return (model.oldText != null ? '± ' : '+ ') + display;
	}
	return model.output ? firstNonBlankLine(model.output, 80) : undefined;
}

export function cls(...names: Array<string | false | null | undefined>): string {
	let out = '';
	for (const n of names) if (typeof n === 'string' && n !== '') out = out ? out + ' ' + n : n;
	return out;
}

export function tr(t: Translate | undefined, key: string, fallback: string, params?: Record<string, unknown>): string {
	if (typeof t === 'function') {
		try {
			const v = t(key, params);
			if (typeof v === 'string' && v !== '' && v !== key) return fillTemplate(v, params);
		} catch { /* fall through */ }
	}
	return params !== undefined ? fillTemplate(fallback, params) : fallback;
}

export function displayTitle(model: MirrorCardModel, t?: Translate): string {
	if (model.kind === 'diff') {
		return (model.tool === 'write_to_file' || model.tool === 'write_file' || model.tool === 'create_file')
			? tr(t, 'tv.write', 'Write') : tr(t, 'tv.edit', 'Edit');
	}
	if (model.kind === 'search') {
		return (model.tool === 'search_web' || model.tool === 'web_search')
			? tr(t, 'tv.webSearch', 'Web Search') : tr(t, 'tv.search', 'Search');
	}
	const entry = KIND_TITLES[model.kind];
	if (entry) return tr(t, entry[0], entry[1]);
	if (model.tool && model.tool !== 'agy_tool') {
		return model.server ? `${model.server}: ${model.tool}` : model.tool.replace(UNDERSCORE_RE, ' ');
	}
	return tr(t, 'tv.tool', 'Tool');
}

export function displaySummary(model: MirrorCardModel, cwd?: string, home?: string, t?: Translate): string {
	const look = (k: string, fb: string, p?: Record<string, unknown>) => (t ? tr(t, k, fb, p) : translateOr(k, fb, p));
	if (model.kind === 'checklist' && model.checklist?.length) {
		const sum = summarizeChecklist(model.checklist);
		const progress = look('tv.checklistProgress', '{done}/{total} steps', { done: sum.done, total: sum.total });
		if (sum.activeTitle) return `${progress} · ${sum.activeTitle}`;
		if (sum.inProgress > 1) return `${progress} · ${look('tv.checklistInProgress', '{count} in progress', { count: sum.inProgress })}`;
		return progress;
	}
	if (model.kind === 'focus') return model.brief || model.title;
	if (model.kind === 'terminal') return model.command ?? model.title;
	if (model.kind === 'diff') return relativize(model.path ?? 'file', cwd, home);
	if (model.kind === 'read') return model.path ? relativize(model.path, cwd, home) : model.title;
	if (model.kind === 'search') return model.title.replace(SEARCH_PREFIX_RE, '') || model.title;
	if (model.kind === 'list') return model.title.replace(LIST_PREFIX_RE, '') || model.title;
	if (model.kind === 'image') return model.prompt || model.title;
	if (model.server && model.title.startsWith(model.server + ': ')) return model.title.slice(model.server.length + 2);
	return model.title;
}

export function diffStat(model: MirrorCardModel): string | null {
	if (model.kind !== 'diff') return null;
	const oldLines = countLines(model.oldText ?? '');
	const newLines = countLines(model.newText ?? '');
	if (oldLines === 0 && newLines === 0) return null;
	return oldLines === 0 ? `+${newLines}` : `+${newLines} -${oldLines}`;
}
