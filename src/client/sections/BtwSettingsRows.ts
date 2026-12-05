import { modelEfforts, orchestratorRoleModels, translateEffortOptions, translateModelOptions, type EffortLabels } from '../config-options.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { h } from '../react.ts';
import type { CatalogModelView, StatusPayload } from '../status.ts';
import { S } from '../styles.ts';
import { Row, rowCaption } from '../ui/Row.ts';
import { ROW_GAP_8_10, SELECT_EFFORT, selectEl } from './helpers.ts';

export function renderBtwRow(
	t: Translator, status: StatusPayload, catalogModels: ReadonlyArray<CatalogModelView>,
	loadingAction: string | null, setCfg: (key: string, value: unknown) => Promise<void>, labels: EffortLabels,
): unknown {
	const selectable = orchestratorRoleModels(catalogModels);
	const currentModel = status.btwModel ?? '', currentEffort = status.btwEffort ?? '';
	const onModelChange = async (nextModel: string): Promise<void> => {
		await setCfg('btwModel', nextModel);
		if (currentEffort.trim() === '') return;
		const trimmed = nextModel.trim();
		const entry = trimmed ? selectable.find((m) => m.id === trimmed) : undefined;
		const supported = entry ? modelEfforts(entry) : undefined;
		if (supported !== undefined && !supported.includes(currentEffort.trim().toLowerCase())) await setCfg('btwEffort', '');
	};
	return h(Row, {
		key: 'btw-model-row', style: ROW_GAP_8_10, left: rowCaption(t('config.btw'), t('config.btwDesc')),
		right: h('div', { style: S.cfgRowRight },
			selectEl(currentModel, translateModelOptions(currentModel, selectable, t('config.translateModelAuto')), loadingAction === 'config:btwModel', (v) => void onModelChange(v), t('config.btwModel'), t('config.btwModelDesc')),
			selectEl(currentEffort, translateEffortOptions(currentEffort, labels, currentModel, selectable), loadingAction === 'config:btwEffort', (v) => void setCfg('btwEffort', v), t('config.btwEffort'), t('config.btwEffortDesc'), SELECT_EFFORT)),
	});
}
