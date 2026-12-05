export type ReactApi = {
	createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown;
	useState: <S>(initial: S) => [S, (next: S | ((prev: S) => S)) => void];
	useEffect?: (setup: () => (() => void) | void, deps?: unknown[]) => void;
};

export function react(): ReactApi {
	const mod = require('react') as unknown;
	if (mod == null) throw new Error('dsh-agy-link toolview requires react at render time (browser host)');
	return mod as ReactApi;
}

export function hx(type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): unknown {
	return react().createElement(type, props, ...children);
}

type DocLike = {
	getElementById(id: string): unknown;
	createElement(tag: string): { id?: string; textContent?: string };
	head?: { appendChild(n: unknown): void };
	documentElement?: { appendChild(n: unknown): void };
};

export function injectToolStyle(id: string, css: string): void {
	const doc = (globalThis as unknown as { document?: DocLike }).document;
	if (!doc || doc.getElementById(id) !== null) return;
	const st = doc.createElement('style');
	st.id = id;
	st.textContent = css;
	(doc.head ?? doc.documentElement)?.appendChild(st);
}
