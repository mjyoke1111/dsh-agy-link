let isScrolling = false;
let scrollTimer: ReturnType<typeof setTimeout> | null = null;
let listenerAttached = false;
const settleListeners = new Set<() => void>();
const idleListeners = new Set<() => void>();
let overlaySuspended = false;
let overlaySuspendRefs = 0;
let scrollClassApplied = false;

const SCROLL_EVENTS = ['scroll', 'wheel', 'touchmove'] as const;
const SCROLL_OPTS = { passive: true, capture: true } as const;

const runAll = (set: Set<() => void>): void => { for (const fn of set) try { fn(); } catch {} };

function syncScrollClass(active: boolean): void {
	if (typeof document === 'undefined' || !document.documentElement) return;
	try {
		document.documentElement.classList.toggle('agy-scrolling', active);
		scrollClassApplied = active;
	} catch {}
}

function flushResume(): void {
	if (scrollClassApplied) syncScrollClass(false);
	runAll(settleListeners);
}

function onScrollActivity(): void {
	if (!isScrolling) {
		isScrolling = true;
		if ((overlaySuspended || overlaySuspendRefs > 0) && !scrollClassApplied) syncScrollClass(true);
	}
	if (scrollTimer !== null) clearTimeout(scrollTimer);
	scrollTimer = setTimeout(() => {
		isScrolling = false;
		scrollTimer = null;
		if (scrollClassApplied) syncScrollClass(false);
		runAll(idleListeners);
		if (!overlaySuspended && overlaySuspendRefs === 0) runAll(settleListeners);
	}, 150);
}

export function isScrollActive(): boolean { return isScrolling; }
export function isOverlaySuspended(): boolean { return overlaySuspended || overlaySuspendRefs > 0; }
export function isInteractionLocked(): boolean { return isScrolling || overlaySuspended || overlaySuspendRefs > 0; }

export function setOverlaySuspended(active: boolean): void {
	if (overlaySuspended === active) return;
	overlaySuspended = active;
	if (!active && overlaySuspendRefs === 0) flushResume();
}

export function acquireOverlaySuspend(): () => void {
	overlaySuspendRefs += 1;
	let released = false;
	return () => {
		if (released) return;
		released = true;
		overlaySuspendRefs = Math.max(0, overlaySuspendRefs - 1);
		if (!overlaySuspended && overlaySuspendRefs === 0) flushResume();
	};
}

export function setScrollActiveForTest(active: boolean): void {
	isScrolling = active;
	syncScrollClass(active);
}

export function settleScrollForTest(): void {
	syncScrollClass(false);
	runAll(idleListeners);
	if (!overlaySuspended && overlaySuspendRefs === 0) runAll(settleListeners);
}

export function onScrollSettle(fn: () => void): () => void {
	ensureScrollListener();
	settleListeners.add(fn);
	return () => { settleListeners.delete(fn); };
}

export function onScrollIdle(fn: () => void): () => void {
	ensureScrollListener();
	idleListeners.add(fn);
	return () => { idleListeners.delete(fn); };
}

export function ensureScrollListener(): void {
	if (typeof window === 'undefined' || typeof window.addEventListener !== 'function' || listenerAttached) return;
	listenerAttached = true;
	for (const ev of SCROLL_EVENTS) window.addEventListener(ev, onScrollActivity, SCROLL_OPTS);
}

export function disposeScrollListener(): void {
	if (typeof window === 'undefined' || typeof window.removeEventListener !== 'function' || !listenerAttached) return;
	for (const ev of SCROLL_EVENTS) window.removeEventListener(ev, onScrollActivity, true);
	listenerAttached = false;
	if (scrollTimer !== null) { clearTimeout(scrollTimer); scrollTimer = null; }
	settleListeners.clear();
	idleListeners.clear();
	isScrolling = false;
	syncScrollClass(false);
	overlaySuspended = false;
	overlaySuspendRefs = 0;
}
