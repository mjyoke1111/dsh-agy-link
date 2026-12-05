import { BRAND_PATHS } from './brand-icons.ts';
import { useStatusSelector } from './status.ts';
import { h, useState, win, STYLE_ID } from './translate-context.ts';

const CSS = `
.agy-tsl-card { --agy-tsl-hairline: var(--dsw-alias-border-l1, rgba(127,127,127,.2)); --agy-tsl-surface: var(--dsw-alias-markdown-code-block, rgba(127,127,127,.06)); --agy-tsl-banner: var(--dsw-alias-markdown-code-block-banner, rgba(127,127,127,.04)); margin: 12px 0 4px 0; border: 0.5px solid var(--agy-tsl-hairline); border-radius: var(--dsw-radius-md, 12px); background: var(--agy-tsl-surface); overflow: hidden; }
body[data-ds-dark-theme] .agy-tsl-card, body.dark .agy-tsl-card, [data-theme="dark"] .agy-tsl-card { --agy-tsl-hairline: var(--dsw-alias-border-l1, rgba(255,255,255,.10)); --agy-tsl-surface: var(--dsw-alias-markdown-code-block, rgba(255,255,255,.04)); --agy-tsl-banner: var(--dsw-alias-markdown-code-block-banner, rgba(255,255,255,.03)); }
.agy-tsl-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-height: 32px; padding: 4px 8px 4px 12px; background: var(--agy-tsl-banner); border-bottom: 0.5px solid var(--agy-tsl-hairline); font-size: 12px; line-height: 20px; color: var(--dsw-alias-label-tertiary, #8a8f98); }
.agy-tsl-badge { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.agy-tsl-mark { display: block; width: 14px; height: 14px; flex: 0 0 auto; color: inherit; }
.agy-tsl-badge > .agy-tsl-mark { color: var(--dsw-alias-state-business-primary, #4176e6); }
.agy-tsl-label { font-size: 12px; font-weight: 500; white-space: nowrap; color: var(--dsw-alias-label-secondary, #4a4c55); }
.agy-tsl-meta { flex: 1 1 auto; min-width: 0; font-size: 11.5px; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-caption, #8a8f98); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agy-tsl-actions { display: inline-flex; align-items: center; gap: 2px; flex: 0 0 auto; margin-left: auto; }
.agy-tsl-btn { display: inline-flex; align-items: center; gap: 4px; margin: 0; padding: 2px 6px; border: 0; border-radius: var(--dsw-radius-xs, 4px); background: transparent; color: var(--dsw-alias-label-tertiary, #8a8f98); font: inherit; font-size: 11.5px; line-height: 16px; cursor: pointer; transition: background-color .1s ease, color .1s ease; }
.agy-tsl-btn:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); color: var(--dsw-alias-label-primary, #1a1c21); }
.agy-tsl-btn[data-active="true"] { color: var(--dsw-alias-label-primary, #1a1c21); }
.agy-tsl-body { padding: 10px 14px 12px 14px; font-size: var(--dsw-font-markdown-base-font-size, 14px); line-height: var(--dsw-font-markdown-base-line-height, 24px); color: var(--dsw-alias-label-primary, #1a1c21); overflow-wrap: break-word; }
.agy-tsl-body p { margin: 0 0 8px 0; }
.agy-tsl-body p:last-child { margin-bottom: 0; }
.agy-tsl-body ul, .agy-tsl-body ol { margin: 0 0 8px 0; padding-left: 22px; }
.agy-tsl-body li { margin: 2px 0; }
.agy-tsl-body h4, .agy-tsl-body h5 { margin: 12px 0 6px 0; font-size: 14px; line-height: 22px; }
.agy-tsl-body code { font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: .9em; padding: 1px 4px; border-radius: var(--dsw-radius-xs, 4px); background: var(--dsw-alias-markdown-inline-code, rgba(127,127,127,.16)); }
.agy-tsl-body pre { margin: 0 0 8px 0; padding: 10px 12px; overflow-x: auto; border: 0.5px solid var(--agy-tsl-hairline); border-radius: var(--dsw-radius-sm, 8px); background: var(--agy-tsl-banner); }
.agy-tsl-body pre code { background: transparent; padding: 0; font-size: 12.5px; }
.agy-tsl-original { margin: 0; padding: 10px 14px; border-top: 0.5px dashed var(--dsw-alias-border-l2, rgba(127,127,127,.28)); font-size: 12.5px; line-height: 1.6; color: var(--dsw-alias-label-secondary, #4a4c55); white-space: pre-wrap; max-height: 260px; overflow: auto; }
[data-chat-flow-kind="assistant-step"]:has(+ [data-chat-flow-kind="agy-translation"] .agy-tsl-card[data-display="replace"][data-show-original="false"]) { display: none !important; }
.agy-tsl-card[data-display="replace"] { margin: 0; border: 0; border-radius: 0; background: transparent; overflow: visible; }
.agy-tsl-card[data-display="replace"] .agy-tsl-body { padding: 0; }
.agy-tsl-replace-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 6px; font-size: 12px; line-height: 20px; color: var(--dsw-alias-label-tertiary, #8a8f98); }
.agy-tsl-replace-bar .agy-tsl-actions { margin-left: 0; }
.agy-tsl-icon { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-tertiary, #8a8f98); cursor: pointer; transition: background .15s ease, color .15s ease; }
.agy-tsl-icon:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.14)); color: var(--dsw-alias-label-primary, #1a1c21); }
.agy-tsl-icon:disabled { cursor: default; }
.agy-tsl-icon[data-state="working"] { color: var(--dsw-alias-state-business-primary, #2563eb); cursor: wait; }
.agy-tsl-icon[data-state="done"] { color: var(--dsw-alias-state-success-primary, #22c55e); }
.agy-tsl-icon[data-state="error"] { color: var(--dsw-alias-state-error-primary, #ef4444); }
.agy-tsl-icon svg { width: 15px; height: 15px; display: block; }
@keyframes agy-tsl-spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }
.agy-tsl-wrap { position: relative; display: inline-flex; align-items: center; }
.agy-tsl-tip { position: fixed; z-index: 1100; padding: 3px 7px; border-radius: var(--dsw-radius-sm, 8px); background: var(--dsw-alias-tooltip-bg, #1f2229); color: var(--dsw-static-neutral-bluish-00, #fff); font-size: 13px; line-height: 20px; font-weight: 400; letter-spacing: normal; white-space: pre-line; overflow-wrap: break-word; text-align: center; box-sizing: border-box; width: max-content; max-width: min(50vw, calc(100vw - 24px)); pointer-events: none; animation: agy-tsl-tip-in .15s var(--ds-ease-in-out, ease-in-out); }
@keyframes agy-tsl-tip-in { 0% { opacity: 0; } 100% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .agy-tsl-tip { animation: none; } }
`;

const INLINE_RE = /(\*\*[^*]+\*\*|`[^`]+`)/g;
const CRLF_RE = /\r\n?/g;
const FENCE_RE = /^```/;
const HEAD_RE = /^#{1,4}\s+/;
const UL_RE = /^\s*[-*]\s+/;
const OL_RE = /^\s*\d+[.)]\s+/;

const HEAD_PROPS = { className: 'agy-tsl-head' };
const BADGE_PROPS = { className: 'agy-tsl-badge' };
const LABEL_PROPS = { className: 'agy-tsl-label' };
const ACTIONS_PROPS = { className: 'agy-tsl-actions' };
const BODY_PROPS = { className: 'agy-tsl-body' };
const REPLACE_BAR_PROPS = { className: 'agy-tsl-replace-bar' };
const ORIG_PROPS = { className: 'agy-tsl-original' };
const GEMINI_MARK = h('svg', { viewBox: '0 0 24 24', className: 'agy-tsl-mark', 'aria-hidden': 'true', focusable: 'false' }, h('path', { d: BRAND_PATHS.gemini, fill: 'currentColor' }));

export function injectStyles(): void {
	if (typeof document === 'undefined') return;
	const doc = win.document;
	if (doc === null || doc === undefined) return;
	const existing = doc.getElementById(STYLE_ID) as { textContent?: string } | null | undefined;
	if (existing !== null && existing !== undefined) {
		if (existing.textContent !== CSS) existing.textContent = CSS;
		return;
	}
	const st = doc.createElement('style');
	st.id = STYLE_ID;
	st.textContent = CSS;
	(doc.head ?? doc.documentElement)?.appendChild(st);
}

function inline(text: string): unknown[] {
	const out: unknown[] = [];
	INLINE_RE.lastIndex = 0;
	let last = 0;
	let i = 0;
	let m: RegExpExecArray | null;
	while ((m = INLINE_RE.exec(text)) !== null) {
		if (m.index > last) out.push(text.slice(last, m.index));
		const tok = m[1] ?? '';
		out.push(tok.startsWith('**') ? h('strong', { key: 'b' + i }, tok.slice(2, -2)) : h('code', { key: 'c' + i }, tok.slice(1, -1)));
		last = m.index + tok.length;
		i++;
	}
	if (last < text.length) out.push(text.slice(last));
	return out;
}

export function renderMarkdown(text: string): unknown {
	const lines = text.replace(CRLF_RE, '\n').split('\n');
	const blocks: unknown[] = [];
	let i = 0;
	let key = 0;
	while (i < lines.length) {
		const line = lines[i] ?? '';
		const trimmed = line.trim();
		if (trimmed === '') { i++; continue; }
		if (FENCE_RE.test(trimmed)) {
			const lang = trimmed.slice(3).trim();
			const body: string[] = [];
			i++;
			while (i < lines.length && !FENCE_RE.test((lines[i] ?? '').trim())) body.push(lines[i++] ?? '');
			i++;
			blocks.push(h('pre', { key: 'p' + key++ }, h('code', lang === '' ? null : { 'data-lang': lang }, body.join('\n'))));
			continue;
		}
		if (HEAD_RE.test(line)) { blocks.push(h('h4', { key: 'h' + key++ }, inline(line.replace(HEAD_RE, '')))); i++; continue; }
		if (UL_RE.test(line) || OL_RE.test(line)) {
			const ordered = !UL_RE.test(line);
			const re = ordered ? OL_RE : UL_RE;
			const items: unknown[] = [];
			while (i < lines.length && re.test(lines[i] ?? '')) items.push(h('li', { key: (ordered ? 'n' : 'l') + key++ }, inline((lines[i++] ?? '').replace(re, ''))));
			blocks.push(h(ordered ? 'ol' : 'ul', { key: (ordered ? 'o' : 'u') + key++ }, items));
			continue;
		}
		const para: string[] = [];
		while (i < lines.length) {
			const cur = lines[i] ?? '';
			const ct = cur.trim();
			if (ct === '' || FENCE_RE.test(ct) || HEAD_RE.test(cur) || UL_RE.test(cur) || OL_RE.test(cur)) break;
			para.push(cur);
			i++;
		}
		blocks.push(h('p', { key: 't' + key++ }, inline(para.join('\n'))));
	}
	return h('div', null, blocks);
}

interface TranslationCardData { text?: string; original?: string; model?: string; effort?: string; accountId?: string; createdAt?: number }

export function geminiMark(): unknown { return GEMINI_MARK; }

export const TranslationCard = (props?: Record<string, unknown>): unknown => {
	const data = ((props?.node ?? {}) as { data?: TranslationCardData }).data ?? {};
	const t = (key: string, fallback?: string): string => {
		const fn = props?.t as ((k: string) => string) | undefined;
		if (typeof fn !== 'function') return fallback ?? key;
		try {
			const v = fn(key);
			return v === key && fallback !== undefined ? fallback : v;
		} catch { return fallback ?? key; }
	};
	const [open, setOpen] = useState(true);
	const [showOriginal, setShowOriginal] = useState(false);
	const [copied, setCopied] = useState(false);
	const replace = useStatusSelector((s) => s?.translateDisplay === 'replace');
	const text = typeof data.text === 'string' ? data.text : '';
	const original = typeof data.original === 'string' ? data.original : '';
	if (text.trim() === '') return null;
	const meta = [data.model, data.effort, data.accountId].filter((v): v is string => typeof v === 'string' && v !== '').join(' · ');
	const copy = (): void => {
		void win.navigator?.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => undefined);
	};
	const action = (key: string, label: string, onClick: () => void, active?: boolean): unknown =>
		h('button', { key, type: 'button', className: 'agy-tsl-btn', ...(active === undefined ? null : { 'data-active': active ? 'true' : 'false' }), onClick }, label);
	const badge = t('tsl.badge', 'Gemini translation');
	const badgeEl = h('span', BADGE_PROPS, GEMINI_MARK, h('span', LABEL_PROPS, badge));
	const copyLabel = copied ? t('tsl.copied', 'Copied') : t('tsl.copy', 'Copy');
	if (replace) {
		return h('div', { className: 'agy-tsl-card', 'data-agy-translation': 'gemini', 'data-display': 'replace', 'data-show-original': showOriginal ? 'true' : 'false', 'aria-label': badge },
			showOriginal ? null : h('div', BODY_PROPS, renderMarkdown(text) as never),
			h('div', REPLACE_BAR_PROPS, badgeEl, h('span', ACTIONS_PROPS,
				action('original', showOriginal ? t('tsl.showTranslation', 'Show translation') : t('tsl.showOriginal', 'Show original'), () => setShowOriginal(!showOriginal), showOriginal),
				showOriginal ? null : action('copy', copyLabel, copy),
			)),
		);
	}
	return h('div', { className: 'agy-tsl-card', 'data-agy-translation': 'gemini', 'aria-label': badge },
		h('div', HEAD_PROPS,
			badgeEl,
			meta === '' ? null : h('span', { className: 'agy-tsl-meta', title: meta }, meta),
			h('span', ACTIONS_PROPS,
				original === '' ? null : action('original', showOriginal ? t('tsl.hideOriginal', 'Hide original') : t('tsl.showOriginal', 'Show original'), () => setShowOriginal(!showOriginal), showOriginal),
				action('copy', copyLabel, copy),
				action('collapse', open ? t('tsl.collapse', 'Collapse') : t('tsl.expand', 'Expand'), () => setOpen(!open)),
			),
		),
		open ? h('div', BODY_PROPS, renderMarkdown(text) as never) : null,
		showOriginal && original !== '' ? h('pre', ORIG_PROPS, original) : null,
	);
};
