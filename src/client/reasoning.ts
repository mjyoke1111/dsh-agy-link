import { injectStyleOnce, observeBodyMutations } from './dom-observer.ts';
import { isInteractionLocked, onScrollSettle } from './scroll-guard.ts';

const REASONING_CSS = `
div[data-variant="think"] [data-disclosure-row]:hover [class*="iconIdle"], div[data-variant="think"] [class*="row"]:hover [class*="iconIdle"] { opacity: 0 !important; }
div[data-variant="think"] [data-disclosure-row]:hover [class*="chevronHover"], div[data-variant="think"] [class*="row"]:hover [class*="chevronHover"] { opacity: 1 !important; }
div[data-variant="think"] [class*="thinkBody"] { max-height: 360px; overflow-y: auto; overflow-x: hidden; white-space: pre-wrap; word-break: break-word; padding-right: 8px; scrollbar-width: thin; scrollbar-color: var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.2)) transparent; font-family: inherit; }
div[data-variant="think"] [class*="thinkBody"]::-webkit-scrollbar { width: 6px; height: 6px; }
div[data-variant="think"] [class*="thinkBody"]::-webkit-scrollbar-thumb { background: var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.18)); border-radius: 6px; background-clip: padding-box; }
div[data-variant="think"] [class*="thinkBody"]::-webkit-scrollbar-track { background: transparent; margin: 4px 0; }
div[data-variant="think"] [class*="thinkBody"] > span:first-child { font-family: inherit; }
`;

const BANNER_ONLY_RE = /^\[agy(?: thinking turn)?(?: · \d+ (?:thinking )?tokens)?\]\s*$/;
const TURN_ANCESTOR_SEL = '[data-message-id], [data-item-index], [data-index], [data-role="message-content"]';
const THINK_ROW_SEL = 'div[data-variant="think"]:not([data-agy-expanded="true"])';
const handledTurns = new Set<string>();

export function clearHandledTurnsForTest(): void { handledTurns.clear(); }

function getTurnKey(root: HTMLElement, text: string): string {
	const p = root.closest<HTMLElement>(TURN_ANCESTOR_SEL);
	const pid = p?.getAttribute('data-message-id') ?? p?.getAttribute('data-index') ?? p?.getAttribute('data-item-index') ?? '';
	return `${pid}:${text.slice(0, 100)}`;
}

export function tryExpandThinkRow(root: HTMLElement): void {
	if (root.dataset.agyExpanded === 'true') return;
	const body = root.querySelector<HTMLElement>('[class*="thinkBody"]');
	if (!body) return;
	const text = (body.textContent ?? '').trim();
	if (text === '' || BANNER_ONLY_RE.test(text)) return;

	const turnKey = getTurnKey(root, text);
	if (handledTurns.has(turnKey)) { root.dataset.agyExpanded = 'true'; return; }

	const toggle = root.querySelector<HTMLElement>('[data-disclosure-row]')
		?? root.querySelector<HTMLElement>('[class*="disclosure"]')
		?? root.querySelector<HTMLElement>('button');
	if (!toggle) return;

	if (!toggle.dataset.agyClickBound) {
		toggle.dataset.agyClickBound = 'true';
		toggle.addEventListener('click', () => { handledTurns.add(turnKey); }, { capture: true, passive: true });
	}
	if (isInteractionLocked()) return;

	const isExpanded = toggle.getAttribute('aria-expanded') === 'true'
		|| toggle.getAttribute('data-state') === 'open'
		|| root.getAttribute('data-state') === 'open'
		|| toggle.dataset.expanded === 'true'
		|| root.dataset.expanded === 'true'
		|| (!body.hidden && body.style.display !== 'none' && body.clientHeight > 8);

	handledTurns.add(turnKey);
	root.dataset.agyExpanded = 'true';
	if (!isExpanded) try { toggle.click(); } catch {}
}

export function scanThinkingRows(): void {
	if (typeof document === 'undefined' || isInteractionLocked()) return;
	for (const row of Array.from(document.querySelectorAll<HTMLElement>(THINK_ROW_SEL))) tryExpandThinkRow(row);
}

let scanTimer: ReturnType<typeof setTimeout> | null = null;
let unbindBody: (() => void) | null = null;
let unbindSettle: (() => void) | null = null;

function scheduleScan(delayMs = 150): void {
	if (isInteractionLocked() || scanTimer !== null) return;
	scanTimer = setTimeout(() => { scanTimer = null; if (!isInteractionLocked()) scanThinkingRows(); }, delayMs);
}

export function installAutoExpandReasoning(): () => void {
	if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
	disposeAutoExpandReasoning();
	injectStyleOnce('dsh-agy-link-reasoning-css', REASONING_CSS);
	unbindBody = observeBodyMutations(() => scheduleScan(150), scanThinkingRows);
	unbindSettle = onScrollSettle(() => scheduleScan(60));
	return disposeAutoExpandReasoning;
}

export function disposeAutoExpandReasoning(): void {
	unbindBody?.(); unbindBody = null;
	unbindSettle?.(); unbindSettle = null;
	if (scanTimer !== null) { clearTimeout(scanTimer); scanTimer = null; }
}
