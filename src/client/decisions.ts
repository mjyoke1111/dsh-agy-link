import { injectStyleOnce, observeBodyMutations } from './dom-observer.ts';
import { translateOr } from './i18n-bridge.ts';
import { isInteractionLocked, onScrollSettle } from './scroll-guard.ts';

const DECISION_CSS = `
.agy-decision-container { margin: 10px 0 6px 0; padding: 10px 12px; border-radius: 8px; background: var(--dsw-alias-bg-l2, rgba(127, 127, 127, 0.07)); border: 1px dashed var(--dsw-alias-border-l3, rgba(127, 127, 127, 0.3)); }
.agy-decision-header { font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary, #aaa); margin-bottom: 8px; display: flex; align-items: center; gap: 6px; }
.agy-decision-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.agy-decision-chip { background: var(--dsw-alias-bg-l1, rgba(255, 255, 255, 0.05)); border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.25)); color: var(--dsw-alias-label-primary, #eee); padding: 5px 12px; border-radius: 999px; cursor: pointer; font-size: 12px; font-weight: 500; display: inline-flex; align-items: center; gap: 6px; transition: all 0.15s ease; user-select: none; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1); text-align: left; max-width: 100%; }
.agy-decision-chip:hover { background: var(--dsw-alias-bg-hover, rgba(127, 127, 127, 0.18)); border-color: var(--dsw-alias-border-l4, rgba(127, 127, 127, 0.5)); transform: translateY(-1px); box-shadow: 0 2px 6px rgba(0, 0, 0, 0.18); }
.agy-decision-chip:active { transform: translateY(0); }
.agy-decision-chip.selected { background: rgba(16, 185, 129, 0.15); border-color: #10b981; color: #10b981; }
.agy-decision-chip-num { font-weight: 700; opacity: 0.8; }
.agy-decision-chip-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`;

const DECISION_HEADER_REGEX = /(?:请(?:您)?(?:拍板|指示|决定|选择|决策)|decision|next\s+step|choose|拍板|选择方案)/i;
const OPT_TITLE_RE = /^([0-9]+[、.．:]\s*)?(.*?)(?:[：:—\-·]|\n|$)/;
const OPT_PREFIX_RE = /^[0-9]+[、.．:]\s*/;
const HEADING_TAG_RE = /^H[1-4]$/;
const COPY = {
	quickFill: () => translateOr('decision.quickFill', '💬 Click an option to fill it in:'),
	insertTooltip: (text: string) => translateOr('decision.insertTooltip', 'Insert: {text}', { text }),
	insertPayload: (choice: string) => translateOr('decision.insertPayload', 'I choose {choice}', { choice }),
};

export function insertTextIntoChatComposer(text: string): boolean {
	if (typeof document === 'undefined' || !text) return false;
	const inputEl = document.querySelector<HTMLElement>('[data-composer-input]')
		?? document.querySelector<HTMLElement>('[role="textbox"][contenteditable="true"]')
		?? document.querySelector<HTMLTextAreaElement>('textarea');
	if (!inputEl) return false;
	inputEl.focus();

	if (inputEl instanceof HTMLTextAreaElement || inputEl instanceof HTMLInputElement) {
		const start = inputEl.selectionStart ?? inputEl.value.length;
		const end = inputEl.selectionEnd ?? inputEl.value.length;
		inputEl.setRangeText(text, start, end, 'end');
		inputEl.dispatchEvent(new Event('input', { bubbles: true }));
		inputEl.dispatchEvent(new Event('change', { bubbles: true }));
		return true;
	}
	try { if (document.execCommand('insertText', false, text)) return true; } catch {}
	const existing = inputEl.textContent?.trim() ?? '';
	inputEl.textContent = existing ? `${existing} ${text}` : text;
	inputEl.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
	return true;
}

interface ExtractedOption { num?: string; title: string; fullText: string; }

function extractOptionsFromList(container: HTMLElement): ExtractedOption[] {
	const options: ExtractedOption[] = [];
	const items = container.querySelectorAll('li');
	for (let i = 0; i < items.length; i++) {
		const text = (items[i]?.textContent ?? '').trim();
		if (!text) continue;
		const m = OPT_TITLE_RE.exec(text);
		let title = m?.[2]?.trim() || text.slice(0, 50);
		if (title.length > 40) title = title.slice(0, 40) + '…';
		options.push({ num: m?.[1]?.trim() ?? `${i + 1}.`, title, fullText: text });
	}
	return options;
}

export function scanAndEnhanceDecisions(): void {
	if (typeof document === 'undefined' || isInteractionLocked()) return;
	for (const container of Array.from(document.querySelectorAll<HTMLElement>('div[class*="_markdown_"], [data-markdown-variant]'))) {
		if (container.querySelector('.agy-decision-container')) { container.dataset.agyDecisionsScanned = 'true'; continue; }
		const fp = String((container.textContent ?? '').length);
		if (container.dataset.agyDecisionsScanned === 'true' && container.dataset.agyDecisionsFp === fp) continue;
		container.dataset.agyDecisionsFp = fp;

		let attachedAny = false;
		for (const heading of Array.from(container.querySelectorAll('h2, h3, h4, p > strong')) as HTMLElement[]) {
			if (heading.dataset.agyDecisionAttached === 'true') continue;
			if (!DECISION_HEADER_REGEX.test((heading.textContent ?? '').trim())) continue;

			const anchor = heading.tagName === 'STRONG' && heading.parentElement?.tagName === 'P' ? heading.parentElement : heading;
			let sib = anchor.nextElementSibling, targetList: HTMLElement | null = null;
			while (sib) {
				if (sib.tagName === 'OL' || sib.tagName === 'UL') { targetList = sib as HTMLElement; break; }
				if (HEADING_TAG_RE.test(sib.tagName)) break;
				sib = sib.nextElementSibling;
			}
			if (!targetList) continue;
			const options = extractOptionsFromList(targetList);
			if (options.length === 0) continue;

			heading.dataset.agyDecisionAttached = 'true';
			attachedAny = true;
			const box = document.createElement('div');
			box.className = 'agy-decision-container';
			const header = document.createElement('div');
			header.className = 'agy-decision-header';
			const label = document.createElement('span');
			label.textContent = COPY.quickFill();
			header.appendChild(label);
			const chips = document.createElement('div');
			chips.className = 'agy-decision-chips';
			for (const opt of options) {
				const chip = document.createElement('button');
				chip.type = 'button';
				chip.className = 'agy-decision-chip';
				chip.title = COPY.insertTooltip(opt.fullText);
				const numSpan = document.createElement('span');
				numSpan.className = 'agy-decision-chip-num';
				numSpan.textContent = opt.num ?? '👉';
				const textSpan = document.createElement('span');
				textSpan.className = 'agy-decision-chip-text';
				textSpan.textContent = opt.title;
				chip.appendChild(numSpan); chip.appendChild(textSpan);
				chip.onclick = (e) => {
					e.stopPropagation();
					const clean = opt.fullText.replace(OPT_PREFIX_RE, '').trim();
					insertTextIntoChatComposer(COPY.insertPayload((opt.num ? opt.num + ' ' : '') + clean));
					chip.classList.add('selected');
					setTimeout(() => chip.classList.remove('selected'), 1200);
				};
				chips.appendChild(chip);
			}
			box.appendChild(header); box.appendChild(chips);
			targetList.parentNode?.insertBefore(box, targetList.nextSibling);
		}
		container.dataset.agyDecisionsScanned = 'true';
		if (attachedAny) container.dataset.agyDecisionsFp = String((container.textContent ?? '').length);
	}
}

let decisionChipsDispose: (() => void) | null = null;
let decisionScanTimer: ReturnType<typeof setTimeout> | null = null;
let unbindDecisionSettle: (() => void) | null = null;

function scheduleDecisionScan(delayMs = 100): void {
	if (isInteractionLocked() || decisionScanTimer !== null) return;
	decisionScanTimer = setTimeout(() => { decisionScanTimer = null; if (!isInteractionLocked()) scanAndEnhanceDecisions(); }, delayMs);
}

export function installDecisionChips(): () => void {
	if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
	decisionChipsDispose?.();
	injectStyleOnce('dsh-agy-link-decisions-css', DECISION_CSS);
	const unbindBody = observeBodyMutations(() => scheduleDecisionScan(100), scanAndEnhanceDecisions);
	unbindDecisionSettle = onScrollSettle(() => scheduleDecisionScan(200));
	const dispose = (): void => {
		unbindBody();
		unbindDecisionSettle?.(); unbindDecisionSettle = null;
		if (decisionScanTimer !== null) { clearTimeout(decisionScanTimer); decisionScanTimer = null; }
		if (decisionChipsDispose === dispose) decisionChipsDispose = null;
	};
	return (decisionChipsDispose = dispose);
}
