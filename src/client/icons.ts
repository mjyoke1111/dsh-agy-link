import { BRAND_COLORS, BRAND_PATHS, UI_PATHS } from './brand-icons.ts';
import { h } from './react.ts';
import { isScrollActive, onScrollIdle } from './scroll-guard.ts';

export type BrandKey = keyof typeof BRAND_PATHS;
export type UiIconKey = keyof typeof UI_PATHS;

const BRAND_STYLE = { display: 'inline-block', verticalAlign: '-2px', flexShrink: 0 };
const UI_STYLE = { display: 'inline-block', verticalAlign: '-1.5px', flexShrink: 0 };
const AGY_STYLE = { display: 'inline-block', verticalAlign: '-2.5px', flexShrink: 0 };

export function brandIcon(key: BrandKey, size = 13): unknown {
	return h('svg', { viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': true, style: BRAND_STYLE },
		h('path', { d: BRAND_PATHS[key], fill: BRAND_COLORS[key] }));
}

export function uiIcon(key: UiIconKey, size = 12, color = 'currentColor'): unknown {
	const filled = key === 'star';
	return h('svg', { viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': true, style: UI_STYLE },
		h('path', filled
			? { d: UI_PATHS[key], fill: color, stroke: 'none' }
			: { d: UI_PATHS[key], fill: 'none', stroke: color, strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }));
}

export const FAMILY_BRAND: Record<'google' | 'argon' | 'anthropic' | 'openai', BrandKey> = {
	google: 'gemini', argon: 'gemini', anthropic: 'claude', openai: 'openai',
};

const grad = (id: string, x1: string, y1: string, x2: string, y2: string, stops: Array<[string, string, string?]>) =>
	h('linearGradient', { id, x1, y1, x2, y2, gradientUnits: 'userSpaceOnUse' },
		...stops.map(([offset, stopColor, stopOpacity]) => h('stop', stopOpacity ? { offset, stopColor, stopOpacity } : { offset, stopColor })));

const AGY_ICON_CACHE = new Map<number, unknown>();

export function agyIcon(size = 16): unknown {
	const cached = AGY_ICON_CACHE.get(size);
	if (cached !== undefined) return cached;
	const uid = 'agy-logo-' + size;
	const node = h('svg', { viewBox: '0 0 36 36', width: size, height: size, fill: 'none', 'aria-hidden': true, style: AGY_STYLE },
		h('defs', null,
			grad(`${uid}-orb`, '12', '11', '25', '25', [['0%', '#38BDF8'], ['45%', '#6366F1'], ['85%', '#9333EA'], ['100%', '#C026D3']]),
			grad(`${uid}-rf`, '6', '24', '31', '12', [['0%', '#00D2FF'], ['40%', '#38BDF8'], ['70%', '#818CF8'], ['100%', '#F43F5E']]),
			grad(`${uid}-rb`, '7', '12', '29', '24', [['0%', '#38BDF8', '0.4'], ['100%', '#A855F7', '0.4']]),
			grad(`${uid}-hl`, '14', '12', '19', '18', [['0%', '#FFFFFF', '0.65'], ['100%', '#FFFFFF', '0.05']]),
		),
		h('path', { d: 'M 6.8 14.2 C 8.2 9.6 17.8 7.2 26.2 10.8 C 28.0 11.6 29.3 12.6 30.2 13.8', stroke: `url(#${uid}-rb)`, strokeWidth: '2.4', strokeLinecap: 'round' }),
		h('circle', { cx: 18, cy: 18, r: 7.5, fill: `url(#${uid}-orb)` }),
		h('path', { d: 'M 13.2 15.2 A 5.5 5.5 0 0 1 21.0 13.0 A 6.2 6.2 0 0 0 14.0 18.0 Z', fill: `url(#${uid}-hl)` }),
		h('path', { d: 'M 30.2 13.8 C 31.4 18.2 21.8 26.2 12.8 24.2 C 9.4 23.4 7.4 21.8 6.6 19.6', stroke: `url(#${uid}-rf)`, strokeWidth: '2.6', strokeLinecap: 'round' }),
		h('circle', { cx: 8.2, cy: 18.2, r: 2.2, fill: '#00D2FF' }),
		h('circle', { cx: 8.2, cy: 18.2, r: 1.0, fill: '#FFFFFF' }),
		h('circle', { cx: 28.4, cy: 20.4, r: 1.8, fill: '#F43F5E' }),
		h('circle', { cx: 28.4, cy: 20.4, r: 0.8, fill: '#FFFFFF' }),
	);
	AGY_ICON_CACHE.set(size, node);
	return node;
}

const NAV_ICON_MARKER = 'data-dsh-agy-nav-icon';
const NAV_ROW_SELECTOR = '[role="dialog"] nav button, [role="dialog"] nav a, [role="dialog"] aside button, .dsh-settings-nav button';
const NAV_SYNC_DEBOUNCE_MS = 150;
const AGY_NAV_LOGO_URL = `data:image/svg+xml,${encodeURIComponent(
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" fill="none"><defs>'
	+ '<linearGradient id="an-orb" x1="12" y1="11" x2="25" y2="25" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#38BDF8"/><stop offset="45%" stop-color="#6366F1"/><stop offset="85%" stop-color="#9333EA"/><stop offset="100%" stop-color="#C026D3"/></linearGradient>'
	+ '<linearGradient id="an-rf" x1="6" y1="24" x2="31" y2="12" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#00D2FF"/><stop offset="40%" stop-color="#38BDF8"/><stop offset="70%" stop-color="#818CF8"/><stop offset="100%" stop-color="#F43F5E"/></linearGradient>'
	+ '<linearGradient id="an-rb" x1="7" y1="12" x2="29" y2="24" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#38BDF8" stop-opacity="0.4"/><stop offset="100%" stop-color="#A855F7" stop-opacity="0.4"/></linearGradient>'
	+ '<linearGradient id="an-hl" x1="14" y1="12" x2="19" y2="18" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.65"/><stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.05"/></linearGradient>'
	+ '</defs><path d="M 6.8 14.2 C 8.2 9.6 17.8 7.2 26.2 10.8 C 28.0 11.6 29.3 12.6 30.2 13.8" stroke="url(#an-rb)" stroke-width="2.4" stroke-linecap="round"/>'
	+ '<circle cx="18" cy="18" r="7.5" fill="url(#an-orb)"/><path d="M 13.2 15.2 A 5.5 5.5 0 0 1 21.0 13.0 A 6.2 6.2 0 0 0 14.0 18.0 Z" fill="url(#an-hl)"/>'
	+ '<path d="M 30.2 13.8 C 31.4 18.2 21.8 26.2 12.8 24.2 C 9.4 23.4 7.4 21.8 6.6 19.6" stroke="url(#an-rf)" stroke-width="2.6" stroke-linecap="round"/>'
	+ '<circle cx="8.2" cy="18.2" r="2.2" fill="#00D2FF"/><circle cx="8.2" cy="18.2" r="1.0" fill="#FFFFFF"/>'
	+ '<circle cx="28.4" cy="20.4" r="1.8" fill="#F43F5E"/><circle cx="28.4" cy="20.4" r="0.8" fill="#FFFFFF"/></svg>',
)}`;
const NAV_ICON_CSS = `[${NAV_ICON_MARKER}] svg { display: none !important; }
[${NAV_ICON_MARKER}]::before { content: ''; flex: none; width: 16px; height: 16px; background-image: url("${AGY_NAV_LOGO_URL}"); background-repeat: no-repeat; background-position: center; background-size: 16px 16px; opacity: 0.92; transition: opacity 0.15s ease, transform 0.15s ease; }
[${NAV_ICON_MARKER}]:hover::before, [${NAV_ICON_MARKER}][aria-selected="true"]::before, [${NAV_ICON_MARKER}].active::before, [${NAV_ICON_MARKER}][data-state="active"]::before { opacity: 1; transform: scale(1.08); }`;

function isOwnNavRow(rowText: string | null | undefined, wantedLabel: string): boolean {
	const wanted = String(wantedLabel ?? '').trim().toLowerCase();
	const text = String(rowText ?? '').trim().toLowerCase();
	return (!!wanted || !!text) && (text === wanted || text.includes('antigravity'));
}

function isOnlyConversationMutation(mutations: readonly MutationRecord[]): boolean {
	if (mutations.length === 0) return false;
	for (let i = 0; i < mutations.length; i++) {
		const t = mutations[i]?.target as Node | null | undefined;
		const el = t && t.nodeType === 1 ? (t as Element) : t?.parentElement ?? null;
		if (!el || typeof el.closest !== 'function' || el.closest('[data-conversation-scroll]') === null) return false;
	}
	return true;
}

export function installSettingsNavIcon(_ctx: unknown, resolveLabel: () => string): () => void {
	if (typeof document === 'undefined') return () => {};
	const tag = document.createElement('style');
	tag.dataset.plugin = 'dsh-agy-link';
	tag.dataset.pluginCss = 'dsh-agy-link/settings-nav-icon';
	tag.textContent = NAV_ICON_CSS;
	(document.head ?? document.documentElement)?.appendChild(tag);
	let disposed = false;
	let syncTimer: ReturnType<typeof setTimeout> | null = null;
	let unbindScrollIdle: (() => void) | null = null;
	let observer: MutationObserver | null = null;
	const sync = () => {
		syncTimer = null;
		if (disposed || isScrollActive()) return;
		const wanted = resolveLabel();
		for (const row of Array.from(document.querySelectorAll(NAV_ROW_SELECTOR))) {
			const shouldMark = isOwnNavRow(row.textContent, wanted);
			if (shouldMark === row.hasAttribute(NAV_ICON_MARKER)) continue;
			if (shouldMark) row.setAttribute(NAV_ICON_MARKER, '');
			else row.removeAttribute(NAV_ICON_MARKER);
		}
	};
	const schedule = (mutations?: readonly MutationRecord[]) => {
		if (disposed || (mutations && isOnlyConversationMutation(mutations))) return;
		if (isScrollActive()) {
			if (unbindScrollIdle === null) {
				unbindScrollIdle = onScrollIdle(() => {
					const unbind = unbindScrollIdle; unbindScrollIdle = null; unbind?.();
					if (!disposed) schedule();
				});
			}
			return;
		}
		if (syncTimer === null) syncTimer = setTimeout(sync, NAV_SYNC_DEBOUNCE_MS);
	};
	sync();
	const setupObserver = () => {
		if (disposed || !document.body) return;
		try {
			observer = new MutationObserver(schedule);
			observer.observe(document.body, { childList: true, subtree: true, attributeFilter: [NAV_ICON_MARKER] });
		} catch (err) { console.warn('[dsh-agy-link] nav icon observer setup failed:', err); }
	};
	if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', setupObserver, { once: true });
	else setupObserver();
	return () => {
		disposed = true;
		if (syncTimer !== null) { clearTimeout(syncTimer); syncTimer = null; }
		unbindScrollIdle?.(); unbindScrollIdle = null;
		window.removeEventListener('DOMContentLoaded', setupObserver);
		observer?.disconnect(); observer = null;
		for (const row of Array.from(document.querySelectorAll(`[${NAV_ICON_MARKER}]`))) row.removeAttribute(NAV_ICON_MARKER);
		tag.remove();
	};
}
