import { modelEfforts, orchestratorEffortOptions, orchestratorRoleModelsFor, translateModelOptions, type EffortLabels } from '../config-options.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { h } from '../react.ts';
import type { CatalogModelView, StatusPayload } from '../status.ts';
import { S } from '../styles.ts';
import { Row, rowCaption } from '../ui/Row.ts';
import { selectEl } from './helpers.ts';

const ROLE_SPECS = [
	{ role: 'planner', titleKey: 'config.orchestratorPlanner', descKey: 'config.orchestratorPlannerDesc', modelAriaKey: 'config.orchestratorPlannerModel', effortAriaKey: 'config.orchestratorPlannerEffort', modelKey: 'orchestratorPlannerModel', effortKey: 'orchestratorPlannerEffort' },
	{ role: 'executor', titleKey: 'config.orchestratorExecutor', descKey: 'config.orchestratorExecutorDesc', modelAriaKey: 'config.orchestratorExecutorModel', effortAriaKey: 'config.orchestratorExecutorEffort', modelKey: 'orchestratorExecutorModel', effortKey: 'orchestratorExecutorEffort' },
] as const;
const MAX_W_100 = { maxWidth: '100%' } as const;

export function renderOrchestratorRows(
	t: Translator, status: StatusPayload, catalogModels: ReadonlyArray<CatalogModelView>,
	loadingAction: string | null, setCfg: (key: string, value: unknown) => Promise<void>, labels: EffortLabels,
): unknown[] {
	const autoLabel = t('config.orchestratorModelAuto'), busy = Boolean(loadingAction);
	return ROLE_SPECS.map((spec) => {
		const currentModel = status[spec.modelKey] ?? '', currentEffort = status[spec.effortKey] ?? '';
		const roleCatalog = orchestratorRoleModelsFor(spec.role, catalogModels);
		const effortOptions = orchestratorEffortOptions(currentEffort, labels, currentModel, roleCatalog);
		const onModelChange = async (nextModel: string): Promise<void> => {
			await setCfg(spec.modelKey, nextModel);
			if (currentEffort.trim() === '') return;
			const trimmed = nextModel.trim();
			const entry = trimmed ? roleCatalog.find((m) => m.id === trimmed) : undefined;
			const supported = trimmed === '' ? [] : (entry ? modelEfforts(entry) : undefined);
			if (supported !== undefined && !supported.includes(currentEffort.trim().toLowerCase())) await setCfg(spec.effortKey, '');
		};
		return h(Row, {
			key: spec.role, left: rowCaption(t(spec.titleKey), t(spec.descKey)),
			right: h('div', { style: S.cfgRowRight },
				selectEl(currentModel, translateModelOptions(currentModel, roleCatalog, autoLabel), busy, (v) => void onModelChange(v), t(spec.modelAriaKey), undefined, MAX_W_100),
				selectEl(currentEffort, effortOptions, busy || effortOptions.length <= 1, (v) => void setCfg(spec.effortKey, v), t(spec.effortAriaKey))),
		});
	});
}
