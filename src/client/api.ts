export const win = globalThis as unknown as {
	location?: { origin?: string };
	fetch?: (url: string, init?: Record<string, unknown>) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
	open?: (url: string, target?: string) => void;
	document?: { body?: unknown } | null;
	localStorage?: { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
	addEventListener?: (type: string, listener: (ev: any) => void, useCapture?: boolean) => void;
	removeEventListener?: (type: string, listener: (ev: any) => void, useCapture?: boolean) => void;
	navigator?: { clipboard?: { writeText(text: string): Promise<void> } };
};

export const base = win.location?.origin ?? '';
const PLUGIN_BASE = '/plugins/agy-link';
const JSON_HEADERS = { 'Content-Type': 'application/json' } as const;

export { WRITE_TIMEOUT_MS, WARMUP_WRITE_TIMEOUT_MS, STATUS_TIMEOUT_MS } from '../common/timeouts.ts';
import { WRITE_TIMEOUT_MS, WARMUP_WRITE_TIMEOUT_MS, STATUS_TIMEOUT_MS } from '../common/timeouts.ts';

export function timedSignal(ms: number): unknown | undefined {
	return typeof AbortSignal !== 'undefined' && typeof (AbortSignal as { timeout?: unknown }).timeout === 'function'
		? (AbortSignal as { timeout: (ms: number) => unknown }).timeout(ms)
		: undefined;
}

function withSignal(ms: number, init: Record<string, unknown> = {}): Record<string, unknown> {
	const signal = timedSignal(ms);
	if (signal !== undefined) init.signal = signal;
	return init;
}

export async function postJson(path: string, body: Record<string, unknown>, timeoutMs = WRITE_TIMEOUT_MS): Promise<any> {
	try {
		const res = await win.fetch?.(base + path, withSignal(timeoutMs, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) }));
		if (!res) return null;
		try {
			const payload = await res.json();
			return !res.ok && payload !== null && typeof payload === 'object' ? { ok: false, ...(payload as Record<string, unknown>) } : payload;
		} catch { return { ok: res.ok }; }
	} catch { return null; }
}

export async function getJson<T = any>(path: string): Promise<T | null> {
	try {
		const res = await win.fetch?.(base + path, withSignal(STATUS_TIMEOUT_MS));
		return res && res.ok ? ((await res.json()) as T) : null;
	} catch { return null; }
}

export function postPool(action: string, body: Record<string, unknown> = {}, timeoutMs?: number): Promise<any> {
	return postJson(`${PLUGIN_BASE}/pool/${action}`, body, timeoutMs ?? (action === 'warmup' ? WARMUP_WRITE_TIMEOUT_MS : WRITE_TIMEOUT_MS));
}

export function postConfig(key: string, value: unknown): Promise<any> {
	return postJson(`${PLUGIN_BASE}/config`, { key, value });
}
