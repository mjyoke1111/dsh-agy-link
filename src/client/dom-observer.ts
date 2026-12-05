import { isInteractionLocked } from './scroll-guard.ts';

type MutationHandler = (mutations: readonly MutationRecord[]) => void;

const handlers = new Set<MutationHandler>();
const pendingReady = new Set<() => void>();
let sharedObserver: MutationObserver | null = null;
let observedBody: Element | null = null;
let readyBound = false;

export function injectStyleOnce(id: string, css: string, update = false): void {
	if (typeof document === 'undefined') return;
	const existing = document.getElementById(id);
	if (existing !== null) {
		if (update && existing.textContent !== css) existing.textContent = css;
		return;
	}
	const st = document.createElement('style');
	st.id = id;
	st.textContent = css;
	(document.head ?? document.documentElement)?.appendChild(st);
}

function attachObserver(): void {
	if (handlers.size === 0 || typeof MutationObserver !== 'function' || typeof document === 'undefined' || !document.body) return;
	if (sharedObserver !== null && observedBody === document.body) return;
	sharedObserver?.disconnect();
	sharedObserver = null;
	observedBody = null;
	const observer = new MutationObserver((mutations) => {
		if (isInteractionLocked()) return;
		for (const fn of [...handlers]) { try { fn(mutations); } catch {} }
	});
	try {
		observer.observe(document.body, { childList: true, subtree: true });
		sharedObserver = observer;
		observedBody = document.body;
	} catch {}
}

function unbindReady(): void {
	if (!readyBound) return;
	readyBound = false;
	if (typeof document !== 'undefined') document.removeEventListener?.('DOMContentLoaded', flushReady);
	if (typeof window !== 'undefined') window.removeEventListener?.('DOMContentLoaded', flushReady);
}

function flushReady(): void {
	unbindReady();
	attachObserver();
	for (const fn of [...pendingReady]) {
		pendingReady.delete(fn);
		if (handlers.size > 0) try { fn(); } catch {}
	}
}

function bindReady(): void {
	if (readyBound) return;
	readyBound = true;
	if (typeof document !== 'undefined') document.addEventListener?.('DOMContentLoaded', flushReady, { once: true });
	if (typeof window !== 'undefined') window.addEventListener?.('DOMContentLoaded', flushReady, { once: true });
}

export function observeBodyMutations(
	handler: MutationHandler,
	onReady?: () => void,
	opts?: { deferWhileLoading?: boolean },
): () => void {
	if (typeof document === 'undefined') return () => {};
	handlers.add(handler);
	let readyHook: (() => void) | null = onReady ?? null;
	let disposed = false;
	const deferWhileLoading = opts?.deferWhileLoading !== false;

	if (!document.body || (deferWhileLoading && document.readyState === 'loading')) {
		if (readyHook !== null) pendingReady.add(readyHook);
		bindReady();
	} else {
		attachObserver();
		if (readyHook !== null) { const run = readyHook; readyHook = null; run(); }
	}

	return () => {
		if (disposed) return;
		disposed = true;
		handlers.delete(handler);
		if (readyHook !== null) { pendingReady.delete(readyHook); readyHook = null; }
		if (handlers.size === 0) {
			unbindReady();
			sharedObserver?.disconnect();
			sharedObserver = null;
			observedBody = null;
		}
	};
}

export function activeBodyObserverCountForTest(): number {
	return sharedObserver === null ? 0 : 1;
}
