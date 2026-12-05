import { injectStyleOnce, observeBodyMutations } from './dom-observer.ts';
import { translateOr } from './i18n-bridge.ts';
import { getOrigin, openInSystem } from './images/media.ts';
import { showToast } from './images/lightbox.ts';
import { openInRightSidebar } from './images/scanner.ts';
import { isInteractionLocked, onScrollSettle } from './scroll-guard.ts';

const EMBED_CSS = `
.agy-embed-card { display: flex; flex-direction: column; margin: 8px 0; border-radius: 10px; overflow: hidden; border: 0.5px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28)); background: var(--dsw-alias-markdown-code-block, rgba(127, 127, 127, 0.04)); }
.agy-embed-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 10px; font-size: 11.5px; background: var(--dsw-alias-markdown-code-block-banner, rgba(127, 127, 127, 0.06)); border-bottom: 0.5px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.18)); }
.agy-embed-title { font-weight: 600; color: var(--dsw-alias-label-primary, #1e293b); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agy-embed-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.agy-embed-btn { font-size: 11px; padding: 1px 7px; border-radius: 4px; border: 0.5px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.25)); background: transparent; color: var(--dsw-alias-label-secondary, #64748b); cursor: pointer; }
.agy-embed-btn:hover { color: var(--dsw-alias-label-primary, #0f172a); }
.agy-embed-frame { width: 100%; height: 220px; border: none; display: block; background: transparent; }
`;

const STATIC_VARS = {
	'--primary-foreground': '#ffffff', '--success': '#10b981', '--warning': '#f59e0b', '--error': '#ef4444',
	'--chart-1': '#3b82f6', '--chart-2': '#10b981', '--chart-3': '#f59e0b', '--chart-4': '#8b5cf6', '--chart-5': '#ec4899', '--chart-6': '#06b6d4',
};
const WIDGET_PREFIX_RE = /^Widget:\s*/i;
const WS_RE = /\s+/;
let seq = 0;

function readThemePayload(): { type: 'agy-embed-theme'; dark: boolean; vars: Record<string, string> } {
	const root = document.documentElement;
	const cs = typeof getComputedStyle === 'function' ? getComputedStyle(root) : null;
	const pickVar = (a: string, b: string, fb: string): string => cs?.getPropertyValue(a)?.trim() || cs?.getPropertyValue(b)?.trim() || fb;
	const cls = (root.className || '').toLowerCase(), dt = (root.getAttribute('data-theme') || '').toLowerCase();
	const dark = cls.includes('dark') || dt === 'dark' || (!cls.includes('light') && dt !== 'light' && typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)')?.matches === true);
	const bg = pickVar('--dsw-alias-bg-base', '--background', dark ? '#0f172a' : '#ffffff');
	const card = pickVar('--dsw-alias-markdown-code-block', '--card', dark ? '#1e293b' : '#f8fafc');
	const border = pickVar('--dsw-alias-border-l2', '--border', dark ? '#334155' : '#e2e8f0');
	const fg = pickVar('--dsw-alias-label-primary', '--foreground', dark ? '#f1f5f9' : '#0f172a');
	const muted = pickVar('--dsw-alias-label-tertiary', '--muted-foreground', dark ? '#94a3b8' : '#64748b');
	const primary = pickVar('--dsw-alias-state-business-primary', '--primary', '#2563eb');
	return {
		type: 'agy-embed-theme', dark,
		vars: {
			'--background': bg, '--content': bg, '--card': card, '--sidebar': card, '--card-border': border, '--border': border,
			'--foreground': fg, '--muted-foreground': muted, '--placeholder': muted, '--code-foreground': fg,
			'--primary': primary, '--secondary': card, '--secondary-foreground': fg, '--accent': primary, '--link': primary, ...STATIC_VARS,
		},
	};
}

function themeAttrSignature(root: Element): string {
	const raw = typeof (root as { className?: unknown }).className === 'string' ? (root as HTMLElement).className : '';
	const tokens = raw.split(WS_RE).filter((t) => t !== '' && t !== 'agy-scrolling' && t !== 'agy-modal-open').sort().join(' ');
	return `${tokens}\u0000${root.getAttribute?.('data-theme') ?? ''}\u0000${root.getAttribute?.('style') ?? ''}`;
}

export function installAgentEmbedRenderer(): () => void {
	if (typeof window === 'undefined' || typeof document === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
	injectStyleOnce('dsh-agy-link-embed-css', EMBED_CSS);
	const frameMap = new Map<string, HTMLIFrameElement>();
	let scanTimer: ReturnType<typeof setTimeout> | null = null;
	let themePostHandle: { kind: 'raf' | 'timer'; id: number } | null = null;
	let lastThemeSig = document.documentElement ? themeAttrSignature(document.documentElement) : '';

	const prune = () => { for (const [id, f] of frameMap) if (!f.isConnected) frameMap.delete(id); };
	const cancelThemePost = () => {
		if (!themePostHandle) return;
		if (themePostHandle.kind === 'raf' && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(themePostHandle.id);
		else clearTimeout(themePostHandle.id);
		themePostHandle = null;
	};
	const postThemeToAll = () => {
		prune();
		if (frameMap.size === 0) return;
		const payload = readThemePayload();
		for (const f of frameMap.values()) try { f.contentWindow?.postMessage(payload, '*'); } catch {}
	};
	const onThemeMutation = () => {
		prune();
		if (!document.documentElement) return;
		const nextSig = themeAttrSignature(document.documentElement);
		if (nextSig === lastThemeSig) return;
		lastThemeSig = nextSig;
		if (frameMap.size === 0) return;
		cancelThemePost();
		const run = () => { themePostHandle = null; postThemeToAll(); };
		themePostHandle = typeof requestAnimationFrame === 'function'
			? { kind: 'raf', id: requestAnimationFrame(run) }
			: { kind: 'timer', id: setTimeout(run, 0) as unknown as number };
	};

	const mkBtn = (text: string, onClick: () => void) => {
		const b = document.createElement('button');
		b.type = 'button'; b.className = 'agy-embed-btn'; b.textContent = text; b.onclick = onClick;
		return b;
	};

	const scan = () => {
		if (isInteractionLocked()) return;
		prune();
		const origin = getOrigin();
		for (const link of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/plugins/agy-link/embed"]:not([data-agy-embed-scanned])'))) {
			link.dataset.agyEmbedScanned = 'true';
			let rawPath = '';
			try { rawPath = new URL(link.getAttribute('href') || link.href || '', 'http://localhost').searchParams.get('path') ?? ''; } catch { continue; }
			if (!rawPath) continue;
			const embedId = `agy-embed-${++seq}`;
			const titleText = (link.textContent || 'Widget').replace(WIDGET_PREFIX_RE, '').trim() || 'Widget';
			const card = document.createElement('div'); card.className = 'agy-embed-card';
			const header = document.createElement('div'); header.className = 'agy-embed-header';
			const title = document.createElement('span'); title.className = 'agy-embed-title'; title.textContent = titleText; title.title = rawPath;
			const actions = document.createElement('div'); actions.className = 'agy-embed-actions';
			const iframe = document.createElement('iframe');
			iframe.className = 'agy-embed-frame'; iframe.setAttribute('sandbox', 'allow-scripts'); iframe.loading = 'lazy';
			iframe.src = `${origin}/plugins/agy-link/embed?path=${encodeURIComponent(rawPath)}&id=${encodeURIComponent(embedId)}`;
			frameMap.set(embedId, iframe);
			iframe.addEventListener('load', () => { try { iframe.contentWindow?.postMessage(readThemePayload(), '*'); } catch {} });

			const toggleBtn = mkBtn(translateOr('embed.collapse', 'Collapse'), () => {
				const collapsed = iframe.style.display === 'none';
				iframe.style.display = collapsed ? 'block' : 'none';
				toggleBtn.textContent = collapsed ? translateOr('embed.collapse', 'Collapse') : translateOr('embed.expand', 'Expand');
			});
			const openBtn = mkBtn(translateOr('embed.source', 'Source'), () => {
				if (openInRightSidebar(rawPath)) { showToast(translateOr('file.openedInSidebar', 'Opened in the sidebar: {name}', { name: titleText })); return; }
				void openInSystem(rawPath, false).then((r) => {
					if (!r.ok) showToast(translateOr('file.openFailed', 'Could not open: {error}', { error: r.error || translateOr('file.notFound', 'file not found') }));
				});
			});
			actions.appendChild(toggleBtn); actions.appendChild(openBtn);
			header.appendChild(title); header.appendChild(actions);
			card.appendChild(header); card.appendChild(iframe);
			link.style.display = 'none';
			link.insertAdjacentElement('afterend', card);
		}
	};

	const onMessage = (ev: MessageEvent) => {
		const d = ev.data as { type?: unknown; id?: unknown; height?: unknown } | null;
		if (!d || d.type !== 'agy-embed-resize' || typeof d.id !== 'string') return;
		const frame = frameMap.get(d.id);
		if (!frame || !frame.isConnected) { frameMap.delete(d.id); return; }
		if (ev.source !== frame.contentWindow) return;
		const h = Number(d.height);
		if (Number.isFinite(h) && h > 0) frame.style.height = `${Math.max(80, Math.min(800, Math.ceil(h)))}px`;
	};

	const scheduleScan = (delayMs = 100) => {
		if (isInteractionLocked() || scanTimer !== null) return;
		scanTimer = setTimeout(() => { scanTimer = null; scan(); }, delayMs);
	};

	const themeObserver = typeof MutationObserver === 'function' ? new MutationObserver(onThemeMutation) : null;
	const unbindBody = observeBodyMutations(() => scheduleScan(100), scan, { deferWhileLoading: false });
	const unbindSettle = onScrollSettle(() => scheduleScan(130));
	window.addEventListener('message', onMessage);
	if (document.documentElement) themeObserver?.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });

	return () => {
		window.removeEventListener?.('message', onMessage);
		unbindBody(); themeObserver?.disconnect(); unbindSettle(); cancelThemePost();
		if (scanTimer !== null) clearTimeout(scanTimer);
		frameMap.clear();
	};
}
