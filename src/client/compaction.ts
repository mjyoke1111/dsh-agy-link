import { calcTokenReduction, formatCompactionSummary, formatTokenCount } from '../common/compaction.ts';
import { injectStyleOnce, observeBodyMutations } from './dom-observer.ts';
import { translateOr } from './i18n-bridge.ts';
import { isInteractionLocked, onScrollSettle } from './scroll-guard.ts';

const COMPACTION_CSS = `
.agy-compaction-row { --dsh-compaction-header-height: calc(24px + var(--dsh-content-font-delta, 0px)); padding: 2px 0; margin: 6px 0; font-family: inherit; }
.agy-compaction-button { width: 100%; height: var(--dsh-compaction-header-height); border-radius: var(--dsw-radius-sm, 4px); min-width: 0; color: var(--dsw-alias-label-tertiary, #888); font: inherit; font-size: var(--dsh-content-font-size-secondary, 12px); text-align: left; background: transparent; border: none; align-items: center; padding: 0 4px; transition: color 0.1s ease, background 0.1s ease; display: flex; cursor: pointer; box-sizing: border-box; }
.agy-compaction-button:hover { color: var(--dsw-alias-label-secondary, #ccc); background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.08)); }
.agy-compaction-row[data-state="expanded"] .agy-compaction-button { position: sticky; top: 0; z-index: 7; background: var(--dsw-alias-bg-base, #1e1e1e); border-radius: 0; }
.agy-compaction-leading { width: calc(16px + var(--dsh-content-font-delta, 0px)); height: calc(16px + var(--dsh-content-font-delta, 0px)); color: inherit; flex: none; place-items: center; margin-right: 6px; display: inline-grid; }
.agy-compaction-leading svg { width: calc(14px + var(--dsh-content-font-delta, 0px)); height: calc(14px + var(--dsh-content-font-delta, 0px)); }
.agy-compaction-icon-context, .agy-compaction-icon-chevron { grid-area: 1/1; justify-content: center; align-items: center; display: inline-flex; transition: opacity 0.12s ease, transform 0.12s ease; }
.agy-compaction-icon-chevron { opacity: 0; }
.agy-compaction-button:hover .agy-compaction-icon-context, .agy-compaction-row[data-state="expanded"] .agy-compaction-icon-context { opacity: 0; }
.agy-compaction-button:hover .agy-compaction-icon-chevron { opacity: 1; }
.agy-compaction-row[data-state="expanded"] .agy-compaction-icon-chevron { opacity: 1; transform: rotate(90deg); }
.agy-compaction-title { font-weight: 500; color: var(--dsw-alias-label-secondary, #aaa); }
.agy-compaction-sep { margin: 0 6px; color: var(--dsw-alias-label-tertiary, #666); }
.agy-compaction-summary { color: var(--dsw-alias-label-tertiary, #888); font-size: var(--dsh-content-font-size-secondary, 12px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agy-compaction-body { padding: 10px 14px; margin-top: 4px; border-radius: var(--dsw-radius-sm, 6px); background: var(--dsw-alias-bg-l1, rgba(127, 127, 127, 0.05)); border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.15)); color: var(--dsw-alias-label-secondary, #ccc); font-size: 13px; line-height: 1.6; }
.agy-compaction-metrics-bar { display: flex; align-items: center; gap: 8px; padding-bottom: 8px; margin-bottom: 8px; border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.15)); font-size: 12px; }
.agy-metric-item { color: var(--dsw-alias-label-secondary, #bbb); }
.agy-metric-arrow { color: var(--dsw-alias-label-tertiary, #666); font-weight: 600; }
.agy-metric-badge { background: rgba(16, 185, 129, 0.15); color: #10b981; font-weight: 600; padding: 1px 6px; border-radius: 4px; font-size: 11px; }
.agy-compaction-summary-text { white-space: pre-wrap; word-break: break-word; }
`;

const BEFORE_RE = /data-before="(\d+)"/, AFTER_RE = /data-after="(\d+)"/, ITEMS_RE = /data-items="(\d+)"/, SUMMARY_RE = /data-summary="([^"]*)"/;
const LEADING_SVG = '<span class="agy-compaction-leading" aria-hidden="true"><svg class="agy-compaction-icon-context" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"></rect><line x1="7" y1="8" x2="17" y2="8"></line><line x1="7" y1="12" x2="13" y2="12"></line><line x1="7" y1="16" x2="11" y2="16"></line></svg><svg class="agy-compaction-icon-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 5l7 7-7 7"></path></svg></span>';

const safeDecode = (raw: string | null | undefined): string => {
	if (!raw) return '';
	try { return decodeURIComponent(raw); } catch { return ''; }
};

const replaceEl = (target: Element, next: Element): void => {
	if (typeof target.replaceWith === 'function') target.replaceWith(next);
	else target.parentNode?.replaceChild(next, target);
};

export function buildCompactionRow(notice: { beforeTokens: number; afterTokens: number; items?: number; summary?: string }): HTMLElement {
	const { beforeTokens, afterTokens, summary = '' } = notice;
	const row = document.createElement('div');
	row.className = 'agy-compaction-row';
	row.setAttribute('data-state', 'collapsed');

	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'agy-compaction-button';
	button.setAttribute('aria-expanded', 'false');
	button.innerHTML = `${LEADING_SVG}<span class="agy-compaction-title">${translateOr('compaction.contextCompacted', 'Context compacted')}</span><span class="agy-compaction-sep" aria-hidden="true">·</span><span class="agy-compaction-summary">${formatCompactionSummary(beforeTokens, afterTokens)}</span>`;

	const body = document.createElement('div');
	body.className = 'agy-compaction-body';
	body.style.display = 'none';
	const metricsBar = document.createElement('div');
	metricsBar.className = 'agy-compaction-metrics-bar';
	metricsBar.innerHTML = `<span class="agy-metric-item"><strong>${translateOr('compaction.before', 'Before')}:</strong> ${formatTokenCount(beforeTokens)} tokens</span><span class="agy-metric-arrow">→</span><span class="agy-metric-item"><strong>${translateOr('compaction.after', 'After')}:</strong> ${formatTokenCount(afterTokens)} tokens</span><span class="agy-metric-badge">${calcTokenReduction(beforeTokens, afterTokens)}</span>`;
	body.appendChild(metricsBar);

	if (summary.trim() !== '') {
		const sc = document.createElement('div');
		sc.className = 'agy-compaction-summary-text';
		sc.textContent = summary;
		body.appendChild(sc);
	}
	button.addEventListener('click', (e) => {
		e.stopPropagation();
		const expanded = row.getAttribute('data-state') === 'expanded';
		row.setAttribute('data-state', expanded ? 'collapsed' : 'expanded');
		button.setAttribute('aria-expanded', String(!expanded));
		body.style.display = expanded ? 'none' : 'block';
	});
	row.appendChild(button); row.appendChild(body);
	return row;
}

const makeCard = (notice: { beforeTokens: number; afterTokens: number; items?: number; summary?: string }): HTMLElement => {
	const c = document.createElement('div');
	c.className = 'agy-compaction-card';
	c.setAttribute('data-agy-compaction-rendered', 'true');
	c.appendChild(buildCompactionRow(notice));
	return c;
};

export function scanAndEnhanceCompactionCards(root: ParentNode = document): void {
	if (typeof document === 'undefined' || isInteractionLocked()) return;

	for (const anchor of Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href*="#agy-compaction"]:not([data-agy-compaction-rendered="true"])'))) {
		anchor.setAttribute('data-agy-compaction-rendered', 'true');
		const href = anchor.getAttribute('href') || '', q = href.indexOf('?');
		const params = new URLSearchParams(q >= 0 ? href.slice(q + 1) : '');
		const card = makeCard({
			beforeTokens: parseInt(params.get('before') || '0', 10),
			afterTokens: parseInt(params.get('after') || '0', 10),
			items: parseInt(params.get('items') || '0', 10),
			summary: safeDecode(params.get('summary')),
		});
		let target: Element = anchor;
		if (target.parentElement?.tagName.toLowerCase() === 'p') target = target.parentElement;
		if (target.parentElement?.tagName.toLowerCase() === 'blockquote') target = target.parentElement;
		replaceEl(target, card);
	}

	for (const card of Array.from(root.querySelectorAll<HTMLElement>('.agy-compaction-card:not([data-agy-compaction-rendered="true"])'))) {
		card.setAttribute('data-agy-compaction-rendered', 'true');
		card.replaceChildren(buildCompactionRow({
			beforeTokens: parseInt(card.dataset.before || '0', 10),
			afterTokens: parseInt(card.dataset.after || '0', 10),
			items: parseInt(card.dataset.items || '0', 10),
			summary: safeDecode(card.dataset.summary),
		}));
	}

	for (const p of Array.from(root.querySelectorAll<HTMLElement>('p:not([data-agy-compaction-scanned="true"]):not([data-agy-compaction-rendered="true"])'))) {
		if (typeof p.closest === 'function' && p.closest('.agy-modal-backdrop, .agy-console, .agy-compaction-card') !== null) {
			p.setAttribute('data-agy-compaction-scanned', 'true'); continue;
		}
		const text = p.textContent || '';
		if (!text.includes('agy-compaction-card')) { p.setAttribute('data-agy-compaction-scanned', 'true'); continue; }
		p.setAttribute('data-agy-compaction-rendered', 'true');
		const card = makeCard({
			beforeTokens: parseInt(BEFORE_RE.exec(text)?.[1] || '0', 10),
			afterTokens: parseInt(AFTER_RE.exec(text)?.[1] || '0', 10),
			items: parseInt(ITEMS_RE.exec(text)?.[1] || '0', 10),
			summary: safeDecode(SUMMARY_RE.exec(text)?.[1]),
		});
		let next = p.nextElementSibling;
		while (next) {
			const sib = next, tag = sib.tagName?.toLowerCase() ?? '', t = (sib.textContent || '').trim();
			if (tag === 'blockquote' || (tag === 'p' && (t === '</div>' || t === ''))) {
				next = sib.nextElementSibling;
				if (typeof sib.remove === 'function') sib.remove();
				else sib.parentNode?.removeChild(sib);
			} else break;
		}
		replaceEl(p, card);
	}
}

let compactionDispose: (() => void) | null = null;
let compactionScanTimer: ReturnType<typeof setTimeout> | null = null;
let unbindCompactionSettle: (() => void) | null = null;

function scheduleCompactionScan(delayMs = 100): void {
	if (isInteractionLocked() || compactionScanTimer !== null) return;
	compactionScanTimer = setTimeout(() => { compactionScanTimer = null; if (!isInteractionLocked()) scanAndEnhanceCompactionCards(); }, delayMs);
}

export function installCompactionCard(): () => void {
	if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
	compactionDispose?.();
	injectStyleOnce('dsh-agy-link-compaction-css', COMPACTION_CSS);
	const unbindBody = observeBodyMutations(() => scheduleCompactionScan(100), () => scanAndEnhanceCompactionCards());
	unbindCompactionSettle = onScrollSettle(() => scheduleCompactionScan(240));
	const dispose = () => {
		unbindBody();
		if (compactionScanTimer !== null) { clearTimeout(compactionScanTimer); compactionScanTimer = null; }
		unbindCompactionSettle?.(); unbindCompactionSettle = null;
		if (compactionDispose === dispose) compactionDispose = null;
	};
	return (compactionDispose = dispose);
}
