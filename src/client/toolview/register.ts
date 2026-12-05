import { NS } from '../locales.ts';
import { AgyMirrorToolView } from './mirror-view.ts';
import { AgyRunCodeToolView } from './run-code-view.ts';

const RUN_CODE_PRIORITY = -1;

export function installAgyToolView(ctx: {
	slots: {
		inject(name: string, register: () => () => void): void;
		register(opts: { name: string; key?: string; id: string; order?: number; priority?: number; label?: string | (() => string); locale?: string }, C: (p: unknown) => unknown): () => void;
	};
}): void {
	try {
		ctx.slots?.inject?.('tool.call.toolview', () => {
			const disposers: (() => void)[] = [];
			const reg = (opts: Parameters<typeof ctx.slots.register>[0], C: Parameters<typeof ctx.slots.register>[1]): void => {
				try { disposers.push(ctx.slots.register(opts, C)); }
				catch (err) { console.warn('[dsh-agy-link] agy tool view slot registration failed:', err); }
			};
			reg({ name: 'tool.call.toolview', key: 'agy_tool', id: 'agy-tool-view', label: 'Antigravity tool', locale: NS }, AgyMirrorToolView as (p: unknown) => unknown);
			reg({ name: 'tool.call.toolview', key: 'run_code', id: 'agy-run-code-view', priority: RUN_CODE_PRIORITY, label: 'Antigravity (code mode)', locale: NS }, AgyRunCodeToolView as (p: unknown) => unknown);
			return () => { for (const d of disposers.reverse()) d(); };
		});
	} catch (err) {
		console.warn('[dsh-agy-link] agy tool view slot registration failed:', err);
	}
}
