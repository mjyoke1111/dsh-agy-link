import { modelMatches } from '../../common/pool-types.ts';
import { effortLabel } from '../../common/reasoning.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { h } from '../react.ts';
import type { CatalogModelView } from '../status.ts';
import { S } from '../styles.ts';
import { Button } from '../ui/Button.ts';
import { COL_6 } from './helpers.ts';

export interface ModelsPanelProps {
	t: Translator; catalogModels: ReadonlyArray<CatalogModelView>; hiddenModelSet: Set<string>; selectedModelSet: Set<string>;
	loadingAction: string | null; setSelectedModels: (ids: ReadonlyArray<string>) => Promise<void>; setHiddenModels?: (ids: ReadonlyArray<string>) => Promise<void>;
}
export interface ChipClickPlan { selected?: string[]; hidden?: string[]; }

const HEAD_STYLE = { color: 'var(--agy-text-primary)', fontWeight: 600, fontSize: '12.5px' } as const;
const CHIPS_WRAP = { display: 'flex', flexWrap: 'wrap', gap: '6px' } as const;
const UNTICKED_STYLE = { opacity: 0.45, textDecoration: 'line-through' } as const;

export function planChipClick({ id, catalogIds, hidden, selected }: {
	id: string; catalogIds: ReadonlyArray<string>; hidden: ReadonlyArray<string>; selected: ReadonlyArray<string>;
}): ChipClickPlan {
	const unrestricted = selected.length === 0;
	const isTicked = (x: string): boolean => unrestricted || selected.some((w) => modelMatches(w, x));
	if (hidden.some((hId) => modelMatches(hId, id))) {
		const plan: ChipClickPlan = { hidden: hidden.filter((hId) => !modelMatches(hId, id)) };
		if (!isTicked(id)) plan.selected = [...selected, id];
		return plan;
	}
	if (!unrestricted) {
		const next = new Set(selected.filter((w) => !modelMatches(w, id)));
		if (!isTicked(id)) next.add(id);
		return { selected: Array.from(next) };
	}
	const hiddenSet = new Set(hidden);
	return { selected: catalogIds.filter((m) => !hiddenSet.has(m) && m !== id) };
}

export function ModelsPanel({ t, catalogModels, hiddenModelSet, selectedModelSet, loadingAction, setSelectedModels, setHiddenModels }: ModelsPanelProps): unknown {
	const unrestricted = selectedModelSet.size === 0;
	const selected = Array.from(selectedModelSet);
	const isVisible = (id: string): boolean => !hiddenModelSet.has(id) && (unrestricted || selected.some((w) => modelMatches(w, id)));
	const visibleCount = catalogModels.filter((m) => isVisible(m.id)).length;
	const busy = loadingAction === 'config:selectedModels' || loadingAction === 'config:hiddenModels';
	const onChipClick = (id: string): void => {
		const plan = planChipClick({ id, catalogIds: catalogModels.map((m) => m.id), hidden: Array.from(hiddenModelSet), selected });
		void (async () => {
			if (plan.hidden !== undefined && setHiddenModels !== undefined) await setHiddenModels(plan.hidden);
			if (plan.selected !== undefined) await setSelectedModels(plan.selected);
		})();
	};
	return h('div', { style: COL_6 },
		h('span', { style: HEAD_STYLE }, t('models.label', { selected: visibleCount, total: catalogModels.length })),
		catalogModels.length === 0 ? h('span', { style: S.muted }, t('models.empty'))
			: h('div', { style: CHIPS_WRAP }, catalogModels.map((m) => {
				const denied = hiddenModelSet.has(m.id), ticked = isVisible(m.id);
				const efforts = (m.efforts ?? []).map((e) => effortLabel(e));
				const title = (efforts.length > 0 ? `${m.id} · ${efforts.join(' / ')}` : m.id) + (denied ? '\n' + t('models.deniedHint') : '');
				return h(Button, { key: m.id, variant: ticked ? 'segActive' : 'seg', title, disabled: busy, style: ticked ? undefined : UNTICKED_STYLE, onClick: () => onChipClick(m.id) }, m.name);
			})),
		h('span', { style: S.muted }, t('models.hint')));
}
