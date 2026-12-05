import { h, useEffect, useState, win, base, currentSessionId, type ClientContextLike } from './translate-context.ts';
import { timedSignal, STATUS_TIMEOUT_MS } from './api.ts';
import { translateOr } from './i18n-bridge.ts';
import { isScrollActive, onScrollIdle } from './scroll-guard.ts';
import { isUiVisible, useStatusSelector } from './status.ts';
import { geminiMark } from './translate-card.ts';

const TRANSLATE_REQUEST_TIMEOUT_MS = 180_000;
const BUSY_POLL_MS = 3_000;
const JSON_HEADERS = { 'Content-Type': 'application/json' } as const;

type ActionState = 'idle' | 'working' | 'done' | 'error';

async function postTranslate(body: Record<string, unknown>): Promise<{ ok?: boolean; text?: string; error?: string; code?: string; model?: string; effort?: string } | null> {
	try {
		const signal = timedSignal(TRANSLATE_REQUEST_TIMEOUT_MS);
		const res = await win.fetch?.(base + '/plugins/agy-link/translate', {
			method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body), ...(signal !== undefined ? { signal } : {}),
		});
		return res ? ((await res.json()) as { ok?: boolean; text?: string; error?: string; code?: string }) : null;
	} catch { return null; }
}

async function getMessageState(sessionId: string, messageId: string): Promise<{ state?: string } | null> {
	try {
		const url = base + '/plugins/agy-link/translate/state?session=' + encodeURIComponent(sessionId) + '&message=' + encodeURIComponent(messageId);
		const signal = timedSignal(STATUS_TIMEOUT_MS);
		const res = await win.fetch?.(url, signal !== undefined ? { signal } : undefined);
		return res ? ((await res.json()) as { state?: string }) : null;
	} catch { return null; }
}

const SVG_BASE_STYLE = { width: '15px', height: '15px', display: 'block' };
const SPINNER_GLYPH = h('svg', {
	viewBox: '0 0 24 24', fill: 'none', className: 'agy-tsl-spinner', 'aria-hidden': 'true',
	style: { ...SVG_BASE_STYLE, animation: 'agy-tsl-spin 0.85s linear infinite', transformOrigin: 'center center' },
}, h('circle', { cx: '12', cy: '12', r: '9', stroke: 'currentColor', strokeWidth: '2.5', strokeDasharray: '38 18', strokeLinecap: 'round', opacity: '0.85' }));

const CHECK_GLYPH = h('svg', {
	viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2.5', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', style: SVG_BASE_STYLE,
}, h('polyline', { points: '20 6 9 17 4 12' }));

const ERROR_GLYPH = h('svg', {
	viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2.2', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', style: SVG_BASE_STYLE,
}, h('circle', { cx: '12', cy: '12', r: '10' }), h('line', { x1: '12', y1: '8', x2: '12', y2: '12' }), h('line', { x1: '12', y1: '16', x2: '12.01', y2: '16' }));

const ICON_BASE_STYLE = {
	display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '24px', height: '24px',
	padding: '0', border: 'none', borderRadius: '6px', background: 'transparent',
};
const ICON_STYLES: Record<ActionState, Record<string, unknown>> = {
	idle: { ...ICON_BASE_STYLE, color: 'var(--dsw-alias-label-tertiary, #8a8f98)', cursor: 'pointer' },
	working: { ...ICON_BASE_STYLE, color: 'var(--dsw-alias-state-business-primary, #2563eb)', cursor: 'wait' },
	done: { ...ICON_BASE_STYLE, color: 'var(--dsw-alias-state-success-primary, #22c55e)', cursor: 'pointer' },
	error: { ...ICON_BASE_STYLE, color: 'var(--dsw-alias-state-error-primary, #ef4444)', cursor: 'pointer' },
};
const TITLE_META: Record<ActionState, readonly [string, string]> = {
	working: ['tsl.translating', 'Translating…'],
	error: ['tsl.retry', 'Retry'],
	done: ['tsl.done', 'Translation ready'],
	idle: ['tsl.actionTip', 'Rewrite this reply in plain language with Gemini'],
};

export const TIP_ID = 'dsh-agy-link-tsl-tip';
const TIP_GAP_PX = 6;
const TIP_MARGIN_PX = 8;
const TIP_MAX_WIDTH_VW = 0.5;

type TipNode = {
	textContent?: string; isConnected?: boolean; hidden?: boolean;
	style: { cssText?: string; display?: string; position?: string; left?: string; top?: string };
	setAttribute?: (k: string, v: string) => void; remove?: () => void;
	getBoundingClientRect?: () => { width: number; height: number };
};
type TipDoc = { body?: { appendChild?: (n: unknown) => void } | null; createElement?: (tag: string) => unknown; getElementById?: (id: string) => unknown };

function tipNode(): TipNode | null {
	if (typeof document === 'undefined') return null;
	const doc = win.document as unknown as TipDoc | null | undefined;
	if (!doc || typeof doc.createElement !== 'function') return null;
	const found = typeof doc.getElementById === 'function' ? (doc.getElementById(TIP_ID) as TipNode | null | undefined) : null;
	if (found !== null && found !== undefined && found.isConnected !== false) return found;
	const created = doc.createElement('div') as TipNode;
	created?.setAttribute?.('id', TIP_ID);
	created?.setAttribute?.('role', 'tooltip');
	created?.setAttribute?.('class', 'agy-tsl-tip');
	if (created) { created.style.cssText = 'position:fixed;display:none;pointer-events:none;z-index:1100'; created.isConnected = true; }
	doc.body?.appendChild?.(created);
	return created ?? null;
}

function showTip(el: unknown, text: string): void {
	const node = tipNode();
	const rect = (el as { getBoundingClientRect?: () => { left: number; width: number; top: number; bottom: number } } | undefined)?.getBoundingClientRect?.();
	if (!node || !rect || typeof rect.top !== 'number' || typeof rect.left !== 'number') return;
	const box = { left: rect.left, width: typeof rect.width === 'number' ? rect.width : 0, top: rect.top, bottom: typeof rect.bottom === 'number' ? rect.bottom : rect.top };
	node.textContent = text;
	node.setAttribute?.('class', 'agy-tsl-tip');
	node.style.position = 'fixed';
	node.style.display = 'inline-flex';
	const size = node.getBoundingClientRect?.() ?? { width: 0, height: 26 };
	const w = win as unknown as { innerWidth?: number; innerHeight?: number };
	const vpW = typeof w.innerWidth === 'number' ? w.innerWidth : 0;
	const vpH = typeof w.innerHeight === 'number' ? w.innerHeight : 0;
	const maxW = vpW > 0 ? Math.max(80, vpW * TIP_MAX_WIDTH_VW) : 0;
	const width = maxW > 0 ? Math.min(size.width, maxW) : size.width;
	let left = box.left + box.width / 2 - width / 2;
	if (vpW > 0) left = Math.min(Math.max(TIP_MARGIN_PX, left), Math.max(TIP_MARGIN_PX, vpW - width - TIP_MARGIN_PX));
	const below = box.bottom + TIP_GAP_PX;
	const top = vpH > 0 && below + size.height > vpH - TIP_MARGIN_PX ? Math.max(TIP_MARGIN_PX, box.top - size.height - TIP_GAP_PX) : below;
	node.style.left = Math.round(left) + 'px';
	node.style.top = Math.round(top) + 'px';
}

function hideTip(): void {
	const node = tipNode();
	if (node) node.style.display = 'none';
}

function tooltipText(props: Record<string, unknown> | undefined, key: string, fallback: string): string {
	const fn = props?.t as ((k: string) => string) | undefined;
	if (typeof fn === 'function') {
		try { const v = fn(key); if (typeof v === 'string' && v !== '' && v !== key) return v; } catch { /* fall through */ }
	}
	return translateOr(key, fallback);
}

const ACTION_STATE = new Map<string, ActionState>();
const ACTION_INFLIGHT = new Set<string>();
const ACTION_LISTENERS = new Map<string, Set<(next: ActionState) => void>>();
const MAX_PROBED_CACHE = 512;
const PROBE_CACHE_TTL_MS = 60_000;
const PROBED_AT = new Map<string, number>();

function markProbed(key: string): void {
	PROBED_AT.delete(key);
	PROBED_AT.set(key, Date.now());
	while (PROBED_AT.size > MAX_PROBED_CACHE) {
		const oldest = PROBED_AT.keys().next().value;
		if (oldest === undefined) break;
		PROBED_AT.delete(oldest);
	}
}

export function actionStateOf(key: string): ActionState {
	return ACTION_INFLIGHT.has(key) ? 'working' : ACTION_STATE.get(key) ?? 'idle';
}

export function setActionState(key: string, next: ActionState): void {
	ACTION_STATE.set(key, next);
	if (next === 'working') ACTION_INFLIGHT.add(key);
	else ACTION_INFLIGHT.delete(key);
	if (next === 'done') markProbed(key);
	else if (next === 'idle') PROBED_AT.delete(key);
	const listeners = ACTION_LISTENERS.get(key);
	if (!listeners) return;
	for (const fn of [...listeners]) { try { fn(next); } catch { /* ignore */ } }
}

export function subscribeActionState(key: string, listener: (next: ActionState) => void): () => void {
	const listeners = ACTION_LISTENERS.get(key) ?? new Set<(next: ActionState) => void>();
	listeners.add(listener);
	ACTION_LISTENERS.set(key, listeners);
	return () => { listeners.delete(listener); if (listeners.size === 0) ACTION_LISTENERS.delete(key); };
}

export const TranslateAction = (props?: Record<string, unknown>): unknown => {
	const messageId = typeof props?.messageId === 'string' ? props.messageId : '';
	const injectedSession = typeof props?.sessionId === 'string' ? props.sessionId : '';
	const ctx = props?.ctx as ClientContextLike | undefined;
	const sessionId = injectedSession !== '' ? injectedSession : ctx === undefined ? '' : currentSessionId(ctx);
	const key = sessionId + '\u0000' + messageId;
	const visible = useStatusSelector((s) => isUiVisible(s, 'showTranslateAction'));
	const [state, setState] = useState<ActionState>(() => actionStateOf(key));

	useEffect(() => subscribeActionState(key, setState), [key]);

	useEffect(() => {
		if (!visible || messageId === '' || sessionId === '' || ACTION_INFLIGHT.has(key)) return;
		const cachedAt = PROBED_AT.get(key);
		if (cachedAt !== undefined && Date.now() - cachedAt < PROBE_CACHE_TTL_MS) return;
		let alive = true;
		let sawBusy = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let cancelScroll: (() => void) | null = null;
		const probe = (): void => {
			void getMessageState(sessionId, messageId).then((res) => {
				if (!alive) return;
				if (res === null) { if (sawBusy) timer = setTimeout(probe, BUSY_POLL_MS); return; }
				if (res.state === 'ready') setActionState(key, 'done');
				else if (res.state === 'busy') { sawBusy = true; setActionState(key, 'working'); timer = setTimeout(probe, BUSY_POLL_MS); }
				else if (sawBusy) setActionState(key, 'idle');
				else markProbed(key);
			});
		};
		if (isScrollActive()) {
			cancelScroll = onScrollIdle(() => { const unbind = cancelScroll; cancelScroll = null; unbind?.(); if (alive) probe(); });
		} else {
			probe();
		}
		return () => { alive = false; if (timer !== undefined) clearTimeout(timer); cancelScroll?.(); cancelScroll = null; };
	}, [key, messageId, sessionId, visible]);

	if (!visible || messageId === '' || sessionId === '') return null;

	const failReset = (): void => {
		setActionState(key, 'error');
		setTimeout(() => { if (!ACTION_INFLIGHT.has(key)) setActionState(key, 'idle'); }, 3_000);
	};
	const run = (e?: { stopPropagation?: () => void; preventDefault?: () => void }): void => {
		e?.stopPropagation?.();
		e?.preventDefault?.();
		hideTip();
		if (state === 'working') return;
		setActionState(key, 'working');
		void postTranslate({ sessionId, messageId, persist: true }).then((res) => {
			if (res?.ok === true) setActionState(key, 'done');
			else failReset();
		}).catch(failReset);
	};

	const [tipKey, tipFb] = TITLE_META[state];
	const title = tooltipText(props, tipKey, tipFb);
	const glyph = state === 'working' ? SPINNER_GLYPH : state === 'done' ? CHECK_GLYPH : state === 'error' ? ERROR_GLYPH : geminiMark();

	return h('span', {
		className: 'agy-tsl-wrap',
		onMouseEnter: (e?: { currentTarget?: unknown }) => showTip(e?.currentTarget, title),
		onFocus: (e?: { currentTarget?: unknown }) => showTip(e?.currentTarget, title),
		onMouseLeave: hideTip,
		onBlur: hideTip,
	}, h('button', {
		type: 'button', className: 'agy-tsl-icon', 'data-state': state, disabled: state === 'working',
		onClick: run, 'aria-label': title, style: ICON_STYLES[state],
	}, glyph));
};
