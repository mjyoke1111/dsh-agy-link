import type { SessionView } from '../common/session-view.ts';
import { getJson, win } from './api.ts';
import { useEffect, useState } from './react.ts';
import { isScrollActive, onScrollIdle } from './scroll-guard.ts';

const SESSION_VIEW_POLL_MS = 1500;

export function isSessionViewEqual(a: SessionView | null, b: SessionView | null): boolean {
	if (a === b) return true;
	if (a === null || b === null) return false;
	return (
		a.model === b.model && a.family === b.family && a.accountId === b.accountId
		&& a.alias === b.alias && a.email === b.email && a.defaultAlias === b.defaultAlias
		&& a.systemHome === b.systemHome && a.source === b.source && a.percent === b.percent
		&& a.window === b.window && a.stale === b.stale && a.cooling === b.cooling && a.eligible === b.eligible
	);
}

export function useSessionView(sessionId: string): SessionView | null {
	const [view, setView] = useState<SessionView | null>(null);
	useEffect(() => {
		if (sessionId === '') return;
		let cancelled = false;
		let inFlight = false;
		let pendingView: SessionView | null = null;
		let cancelScrollWait: (() => void) | null = null;
		const url = `/plugins/agy-link/session-view?session=${encodeURIComponent(sessionId)}`;

		const commit = (next: SessionView): void => setView((prev) => (isSessionViewEqual(prev, next) ? prev : next));
		const clearWait = (): void => {
			if (!cancelScrollWait) return;
			const fn = cancelScrollWait;
			cancelScrollWait = null;
			fn();
		};
		const tick = async (): Promise<void> => {
			if (inFlight || cancelled || (win.document as { hidden?: boolean } | undefined)?.hidden === true) return;
			inFlight = true;
			try {
				const next = await getJson<SessionView>(url);
				if (cancelled || next === null || typeof next !== 'object') return;
				if (isScrollActive()) {
					pendingView = next;
					if (!cancelScrollWait) {
						cancelScrollWait = onScrollIdle(() => {
							clearWait();
							if (cancelled || pendingView === null) return;
							const deferred = pendingView;
							pendingView = null;
							commit(deferred);
						});
					}
					return;
				}
				pendingView = null;
				clearWait();
				commit(next);
			} finally { inFlight = false; }
		};
		void tick();
		const timer = setInterval(() => { void tick(); }, SESSION_VIEW_POLL_MS);
		return () => { cancelled = true; clearInterval(timer); pendingView = null; clearWait(); };
	}, [sessionId]);
	return view;
}
