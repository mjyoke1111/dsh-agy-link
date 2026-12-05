import { insertTextIntoChatComposer } from '../decisions.ts';
import { translateOr } from '../i18n-bridge.ts';
import { cls } from './format.ts';
import { hx, react } from './runtime.ts';
import type { MirrorCardModel } from './types.ts';

const EMPTY_SEL = new Set<string>();

export function QuestionCardBody({ model }: { model: MirrorCardModel }): unknown {
	const questions = model.questions ?? [];
	const [selectedMap, setSelectedMap] = react().useState<Record<number, Set<string>>>({});
	const [inserted, setInserted] = react().useState(false);

	const toggleOption = (qIdx: number, opt: string, isMulti?: boolean) => {
		setSelectedMap((prev) => {
			const current = new Set(prev[qIdx] ?? EMPTY_SEL);
			if (isMulti) {
				if (current.has(opt)) current.delete(opt); else current.add(opt);
			} else {
				current.clear();
				current.add(opt);
			}
			return { ...prev, [qIdx]: current };
		});
	};

	const onInsert = () => {
		const parts: string[] = [];
		for (let i = 0; i < questions.length; i++) {
			const sel = selectedMap[i];
			if (sel && sel.size > 0) parts.push(Array.from(sel).join('; '));
		}
		if (parts.length === 0) return;
		insertTextIntoChatComposer(parts.join('\n'));
		setInserted(true);
		setTimeout(() => setInserted(false), 1500);
	};

	const qNodes = questions.map((q, i) => {
		if (!q) return null;
		const isMulti = q.is_multi_select === true;
		const sel = selectedMap[i] ?? EMPTY_SEL;
		return hx('div', { key: 'q-' + i, className: 'agy-tv-q-item' },
			hx('div', { className: 'agy-tv-q-prompt' }, q.question || 'Please select:'),
			hx('div', { className: 'agy-tv-q-opts' }, ...(q.options ?? []).map((opt, oIdx) => {
				const isChecked = sel.has(opt);
				return hx('button', {
					key: 'opt-' + oIdx, type: 'button', className: cls('agy-tv-q-opt', isChecked && 'selected'),
					onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation(); toggleOption(i, opt, isMulti); },
				},
					hx('span', { className: cls('agy-tv-q-check', isMulti ? 'checkbox' : 'radio', isChecked && 'checked') }),
					hx('span', { className: 'agy-tv-q-opt-text' }, opt));
			})));
	});
	const hasSelection = Object.values(selectedMap).some((s) => s.size > 0);
	return hx('div', { className: 'agy-tv-question-wrap' },
		...qNodes,
		hx('div', { className: 'agy-tv-q-footer' },
			hx('button', {
				type: 'button', className: cls('agy-tv-q-insert-btn', hasSelection && 'active'), disabled: !hasSelection,
				onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation(); onInsert(); },
			}, inserted ? translateOr('question.inserted', '✓ Inserted into the chat') : translateOr('question.insert', '💬 Insert into the chat')),
			model.output ? hx('div', { className: 'agy-tv-q-answered' }, translateOr('question.recorded', 'Recorded: {value}', { value: String(model.output) })) : null));
}
