import { win } from '../api.ts';
import { canOpenOrchestrationTab, openOrchestrationTab } from '../orchestration/tab.ts';
import { h, useEffect, useRef, useState } from '../react.ts';
import { isUiVisible, useAgyStatus } from '../status.ts';
import { Button } from '../ui/Button.ts';
import { portalToBody } from '../ui/Modal.ts';
import { ELLIPSIS } from './helpers.ts';

export interface SubagentItem {
	conversationId: string; role: string; typeName: string; state?: string;
	running: boolean; lastAction: string; startedAt: number; lastAt: number;
}
export interface DurationWords { day: string; hour: string; minute: string; second: string; }

const ROW_STYLE = { display: 'flex', alignItems: 'flex-start', gap: '7px', padding: '5px 8px', borderRadius: '6px', background: 'var(--agy-bg-subbox)' } as const;
const DOT_RUN = { width: '7px', height: '7px', borderRadius: '50%', background: '#10b981', flexShrink: 0, marginTop: '5px' } as const;
const DOT_DONE = { ...DOT_RUN, background: 'var(--agy-text-secondary)' } as const;
const FLEX_BODY = { flex: 1, minWidth: 0 } as const;
const ROLE_ROW = { ...ELLIPSIS, display: 'flex', alignItems: 'baseline', gap: '5px', fontSize: '11.5px', fontWeight: 700, color: 'var(--agy-text-primary)' } as const;
const ROLE_CLIP = { overflow: 'hidden', textOverflow: 'ellipsis' } as const;
const TYPE_STYLE = { fontWeight: 500, fontSize: '10px', color: 'var(--agy-text-secondary)' } as const;
const ACTION_STYLE = { ...ELLIPSIS, fontSize: '10.5px', color: 'var(--agy-text-secondary)', marginTop: '1px' } as const;
const ELAPSED_STYLE = { fontSize: '10px', color: 'var(--agy-text-secondary)', flexShrink: 0, marginTop: '2px' } as const;
const LIST_STYLE = { display: 'flex', flexDirection: 'column', gap: '3px', padding: '8px', minWidth: '260px', maxWidth: '340px' } as const;
const LIST_HEAD = { fontSize: '10px', fontWeight: 700, color: 'var(--agy-text-secondary)', margin: '0 2px 2px' } as const;
const EMPTY_STYLE = { fontSize: '11px', color: 'var(--agy-text-secondary)' } as const;
const TRIGGER_STYLE = { padding: '2px 8px', fontSize: '11px', gap: '4px' } as const;
const TINT_DOT = { color: '#8b5cf6', fontSize: '11px' } as const;
const TINT_CNT = { color: '#8b5cf6', fontWeight: 700, fontSize: '10.5px' } as const;
const POPOVER_BASE = { position: 'fixed', zIndex: 2147483000, background: 'var(--agy-bg-header)', border: '1px solid var(--agy-border-card)', borderRadius: '8px', boxShadow: 'var(--agy-shadow-card)', maxHeight: '60vh', overflow: 'auto' } as const;
const POPOVER_HEAD = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '7px 8px 0' } as const;
const POPOVER_TITLE = { fontSize: '11.5px', color: 'var(--agy-text-primary)' } as const;
const CLOSE_BTN = { background: 'transparent', border: 'none', color: 'var(--agy-text-secondary)', cursor: 'pointer', fontSize: '11px' } as const;
const WRAP_SPAN = { display: 'inline-flex', alignItems: 'center' } as const;

export const isRealSubagentItem = (item: Pick<SubagentItem, 'conversationId' | 'typeName'>): boolean =>
	item.typeName !== 'Background Task' && !item.conversationId.startsWith('task:');

export function groupSubagents(items: readonly SubagentItem[]): { running: SubagentItem[]; finished: SubagentItem[] } {
	const running: SubagentItem[] = [], finished: SubagentItem[] = [];
	for (const it of items) (it.running ? running : finished).push(it);
	return { running, finished };
}

export function formatElapsed(ms: number, w: DurationWords): string {
	const total = Math.max(0, Math.floor(ms / 1000));
	const d = Math.floor(total / 86400), hh = Math.floor((total % 86400) / 3600), mm = Math.floor((total % 3600) / 60), ss = total % 60;
	return d > 0 ? `${d}${w.day} ${hh}${w.hour}` : hh > 0 ? `${hh}${w.hour} ${String(mm).padStart(2, '0')}${w.minute}` : mm > 0 ? `${mm}${w.minute} ${ss}${w.second}` : `${ss}${w.second}`;
}

export function renderSubagentList(t: (key: string) => string, items: readonly SubagentItem[], now: number): unknown {
	const running = items.filter((it) => it.running);
	const words: DurationWords = { day: t('duration.day'), hour: t('duration.hour'), minute: t('duration.minute'), second: t('duration.second') };
	return h('div', { style: LIST_STYLE },
		running.length > 0 ? h('div', { style: LIST_HEAD }, `${t('subagent.running')} ${running.length}`) : null,
		...running.map((it) => h('div', { key: `sub-${it.conversationId}`, style: ROW_STYLE },
			h('span', { style: it.running ? DOT_RUN : DOT_DONE }),
			h('div', { style: FLEX_BODY },
				h('div', { style: ROLE_ROW }, h('span', { style: ROLE_CLIP }, it.role), h('span', { style: TYPE_STYLE }, `· ${it.typeName}`)),
				h('div', { title: it.lastAction, style: ACTION_STYLE }, it.lastAction)),
			h('span', { style: ELAPSED_STYLE }, formatElapsed((it.running ? now : it.lastAt) - it.startedAt, words)))),
		running.length === 0 ? h('div', { style: EMPTY_STYLE }, t('subagent.empty')) : null);
}

export function SubagentControl({ t, items }: { t: (key: string, vars?: Record<string, string | number>) => string; items: readonly SubagentItem[] }): unknown {
	const { status } = useAgyStatus();
	const [open, setOpen] = useState(false);
	const [, setTick] = useState(0);
	const triggerRef = useRef<HTMLElement | null>(null), panelRef = useRef<HTMLElement | null>(null);
	useEffect(() => {
		if (!open) return () => undefined;
		const timer = setInterval(() => setTick((n) => n + 1), 1000);
		const onKey = (e: unknown) => { if ((e as { key?: string } | null)?.key === 'Escape') setOpen(false); };
		const onDown = (e: unknown) => {
			const target = (e as { target?: unknown } | null)?.target;
			if ((panelRef.current as { contains?: (n: unknown) => boolean } | null)?.contains?.(target) !== true && (triggerRef.current as { contains?: (n: unknown) => boolean } | null)?.contains?.(target) !== true) setOpen(false);
		};
		const doc = (win as unknown as { document?: { addEventListener?: (t: string, h: (e: unknown) => void) => void; removeEventListener?: (t: string, h: (e: unknown) => void) => void } }).document;
		doc?.addEventListener?.('keydown', onKey); doc?.addEventListener?.('mousedown', onDown);
		return () => { clearInterval(timer); doc?.removeEventListener?.('keydown', onKey); doc?.removeEventListener?.('mousedown', onDown); };
	}, [open]);
	if (!isUiVisible(status, 'nativeSubagents') || canOpenOrchestrationTab(status)) return null;
	const runningItems = items.filter((i) => i.running && isRealSubagentItem(i));
	if (runningItems.length === 0) return null;
	const trigger = h(Button, { variant: 'pill', title: t('subagent.triggerTitle'), className: 'agy-btn agy-subagent-chain', style: TRIGGER_STYLE, onClick: () => { if (!openOrchestrationTab()) setOpen((v) => !v); } },
		h('span', { style: TINT_DOT }, '●'), h('span', { style: TINT_CNT }, String(runningItems.length)));
	let panel: unknown = null;
	if (open) {
		const rect = triggerRef.current?.getBoundingClientRect?.();
		const top = rect === undefined ? 64 : Math.round(rect.bottom + 6);
		const right = rect === undefined ? 16 : Math.max(8, Math.round(((win as unknown as { innerWidth?: number }).innerWidth ?? 1024) - rect.right));
		panel = portalToBody(h('div', { ref: (el: HTMLElement | null) => { panelRef.current = el; }, role: 'dialog', style: { ...POPOVER_BASE, top: `${top}px`, right: `${right}px` } },
			h('div', { style: POPOVER_HEAD },
				h('strong', { style: POPOVER_TITLE }, `${t('subagent.title')} · ${runningItems.length}`),
				h('button', { type: 'button', style: CLOSE_BTN, onClick: () => setOpen(false) }, t('console.close'))),
			renderSubagentList(t, runningItems, Date.now())));
	}
	return h('span', { ref: (el: HTMLElement | null) => { triggerRef.current = el; }, style: WRAP_SPAN }, trigger, panel);
}
