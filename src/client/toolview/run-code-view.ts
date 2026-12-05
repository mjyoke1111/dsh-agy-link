import { isError, isSettled, parsedArgsRaw } from './args.ts';
import { cardShell, CopyButton, inspectButton, renderCollapsibleToolRow } from './card-bodies.ts';
import { clip, cls, firstNonBlankLine } from './format.ts';
import { IconCodeOutline16 } from './icons.ts';
import { AgyMirrorToolView } from './mirror-view.ts';
import { hx } from './runtime.ts';
import { useToggle } from './toggle.ts';
import type { AgyToolViewProps, ToolBlock } from './types.ts';

const MIRROR_CALL_RE = /tools\['agy_tool'\]\((\{.*?"step":\d+\})\)/;
const REPLAY_TOOL_RE = /replay recorded agy tool step \d+ \(([^)]+)\)/;

function parseAgyMirrorFromCode(argsRaw: string): { run: string; step: number; tool?: string; description?: string } | null {
	try {
		const parsed = JSON.parse(argsRaw) as { code?: unknown; description?: unknown };
		const code = typeof parsed?.code === 'string' ? parsed.code : '';
		const m = MIRROR_CALL_RE.exec(code);
		if (!m) return null;
		const v = JSON.parse(m[1]!) as { run?: unknown; step?: unknown };
		if (typeof v.run !== 'string' || typeof v.step !== 'number') return null;
		const description = typeof parsed.description === 'string' && parsed.description !== '' ? parsed.description : undefined;
		return { run: v.run, step: v.step, tool: REPLAY_TOOL_RE.exec(code)?.[1], description };
	} catch { return null; }
}

export function runCodeModel(block?: ToolBlock): { code: string; title: string } {
	const raw = block !== undefined ? parsedArgsRaw(block) : '{}';
	let code = raw;
	let description: string | undefined;
	try {
		const parsed = JSON.parse(raw) as { code?: unknown; description?: unknown };
		if (typeof parsed?.code === 'string') code = parsed.code;
		if (typeof parsed?.description === 'string' && parsed.description !== '') description = parsed.description;
	} catch { /* show verbatim */ }
	return { code, title: description ?? firstNonBlankLine(code, 120) ?? 'run_code' };
}

export function AgyCodeToolView(props?: AgyToolViewProps): unknown {
	const { block, inspect, t, callId } = props ?? ({} as AgyToolViewProps);
	const model = runCodeModel(block);
	const [open, setOpen] = useToggle(false, callId ? `call:${callId}` : `code:${model.title}`);
	const settle = block !== undefined && isSettled(block);
	const err = block !== undefined && isError(block);
	const translate = (key: string): string => (typeof t === 'function' ? t(key) : key);
	const body = cardShell(
		[IconCodeOutline16(13), hx('span', { className: 'agy-tv-card-path' }, model.title)],
		hx(CopyButton, { text: model.code, labels: [translate('code.copy'), translate('code.copied')] }),
		hx('pre', { className: 'agy-tv-card-content' }, clip(model.code, 16_000)),
		inspectButton(inspect, translate('code.inspect')),
	);
	return renderCollapsibleToolRow({
		open, setOpen, state: !settle ? 'run' : err ? 'err' : 'ok', kind: 'code',
		idleIcon: IconCodeOutline16(14), title: translate('code.title'), inspect, t, body,
		summaryNode: hx('span', { className: cls('agy-tv-summary', err && 'agy-tv-summary-err'), title: model.title }, model.title),
	});
}

export function AgyRunCodeToolView(props?: unknown): unknown {
	const typed = props as AgyToolViewProps | undefined;
	const block = typed?.block;
	const mirror = parseAgyMirrorFromCode(block !== undefined ? parsedArgsRaw(block) : '{}');
	if (mirror === null) return AgyCodeToolView(typed);
	const synthetic = {
		...block,
		call: {
			...((block as { call?: { name?: string; argsRaw?: string } } | undefined)?.call ?? {}),
			name: 'agy_tool',
			argsRaw: JSON.stringify({
				run: mirror.run, step: mirror.step,
				...(mirror.tool !== undefined ? { tool: mirror.tool } : {}),
				...(mirror.description !== undefined ? { input: { description: mirror.description } } : {}),
			}),
		},
	} as unknown as ToolBlock;
	return AgyMirrorToolView({
		...(typed?.callId !== undefined ? { callId: typed.callId } : {}),
		...(typed?.cwd !== undefined ? { cwd: typed.cwd } : {}),
		...(typed?.home !== undefined ? { home: typed.home } : {}),
		...(typed?.openFile !== undefined ? { openFile: typed.openFile } : {}),
		...(typed?.inspect !== undefined ? { inspect: typed.inspect } : {}),
		block: synthetic, t: typed?.t,
	} as never);
}
