export { h, useState, useEffect } from './react.ts';
export { currentSessionId } from './services.ts';
import { serviceOf } from './services.ts';

export type ReactApi = {
	createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown;
	useState: <S>(initial: S | (() => S)) => [S, (next: S | ((prev: S) => S)) => void];
	useEffect: (setup: () => (() => void) | void, deps?: unknown[]) => void;
};

export interface ClientContextLike {
	slots: {
		inject(name: string, register: () => () => void): void;
		register(opts: Record<string, unknown>, Component: (props?: any) => unknown): () => void;
	};
	get?: (name: string) => unknown;
	[key: string]: unknown;
}

export const win = globalThis as unknown as {
	location?: { origin?: string };
	fetch?: (url: string, init?: Record<string, unknown>) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
	navigator?: { clipboard?: { writeText(text: string): Promise<void> } };
	document?: {
		body?: unknown;
		head?: { appendChild(node: unknown): void } | null;
		documentElement?: { appendChild(node: unknown): void } | null;
		getElementById(id: string): unknown;
		createElement(tag: string): { id: string; textContent: string };
	} | null;
};

export const base = win.location?.origin ?? '';
export const STYLE_ID = 'dsh-agy-link-tsl-css-v2';
export const TRANSLATION_KIND = 'agy-translation';
export const TRANSLATION_EVENT_TYPE = 'plugin:agy-link/translation';

export function service<T>(ctx: ClientContextLike, name: string): T | undefined {
	return serviceOf<T>(ctx, name);
}

interface ConversationServiceLike { events?: { register?: (definition: Record<string, unknown>) => undefined | (() => void) } }
type ScopeLike = ClientContextLike & { effect?: (setup: () => () => void, label?: string) => unknown };

export function registerConversationDefinitions(ctx: ClientContextLike, label: string, definitions: () => Array<Record<string, unknown>>): () => void {
	const registerAll = (scope: ClientContextLike): (() => void) => {
		const events = service<ConversationServiceLike>(scope, 'uiConversation')?.events;
		if (typeof events?.register !== 'function') return () => {};
		const disposers: Array<() => void> = [];
		for (const def of definitions()) {
			try {
				const off = events.register(def);
				if (typeof off === 'function') disposers.push(off);
			} catch (e) { console.warn(`[dsh-agy-link] ${label} definition registration failed:`, e); }
		}
		return () => { for (const off of disposers) { try { off(); } catch { /* ignore */ } } };
	};
	const inject = ctx['inject'];
	if (typeof inject !== 'function') return registerAll(ctx);
	const fiber = (inject as (deps: string[], apply: (scope: ScopeLike) => unknown) => unknown).call(ctx, ['uiConversation'], (scope) => {
		if (typeof scope.effect !== 'function') return registerAll(scope);
		scope.effect(() => registerAll(scope), `agy-link: ${label} definitions`);
		return undefined;
	}) as { dispose?: () => unknown } | undefined;
	return () => { try { fiber?.dispose?.(); } catch { /* ignore */ } };
}
