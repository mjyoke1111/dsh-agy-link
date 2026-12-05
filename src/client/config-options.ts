import { isGeminiFamilyModel } from '../common/model-lineup.ts';
import { isOrchestratorModel, isOrchestratorRoleModel, type OrchestratorRole } from '../common/orchestrator.ts';

export interface SelectOption { value: string; label: string }
export interface CatalogModelLike { id?: unknown; name?: unknown; efforts?: unknown }
export interface EffortLabels { auto: string; level: (id: string) => string }

const trimStr = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export function modelEfforts(model: CatalogModelLike | undefined): string[] {
	if (!model || !Array.isArray(model.efforts)) return [];
	const out: string[] = [];
	for (const item of model.efforts) {
		const id = trimStr(item).toLowerCase();
		if (id !== '' && !out.includes(id)) out.push(id);
	}
	return out;
}

export function catalogEfforts(models: ReadonlyArray<CatalogModelLike>): string[] {
	const out: string[] = [];
	for (const model of models) for (const id of modelEfforts(model)) if (!out.includes(id)) out.push(id);
	return out;
}

export function translateModelOptions(current: string, models: ReadonlyArray<CatalogModelLike>, autoLabel: string): SelectOption[] {
	const options: SelectOption[] = [{ value: '', label: autoLabel }];
	const seen = new Set<string>(['']);
	for (const model of models) {
		const id = trimStr(model?.id);
		if (id === '' || seen.has(id)) continue;
		seen.add(id);
		options.push({ value: id, label: trimStr(model?.name) || id });
	}
	const wanted = trimStr(current);
	if (wanted !== '' && !seen.has(wanted)) options.push({ value: wanted, label: wanted });
	return options;
}

export function geminiCatalogModels(models: ReadonlyArray<CatalogModelLike>): CatalogModelLike[] {
	return models.filter((m) => typeof m?.id === 'string' && isGeminiFamilyModel(m.id));
}

export function orchestratorRoleModels(models: ReadonlyArray<CatalogModelLike>): CatalogModelLike[] {
	return models.filter((m) => typeof m?.id === 'string' && !isOrchestratorModel(m.id));
}

export function orchestratorRoleModelsFor(role: OrchestratorRole, models: ReadonlyArray<CatalogModelLike>): CatalogModelLike[] {
	return models.filter((m) => typeof m?.id === 'string' && !isOrchestratorModel(m.id) && isOrchestratorRoleModel(role, m.id));
}

export function orchestratorEffortOptions(current: string, labels: EffortLabels, modelId: string, models: ReadonlyArray<CatalogModelLike>): SelectOption[] {
	if (modelId.trim() === '') {
		const cur = current.trim().toLowerCase();
		return cur !== '' ? [{ value: '', label: labels.auto }, { value: cur, label: labels.level(cur) }] : [{ value: '', label: labels.auto }];
	}
	return translateEffortOptions(current, labels, modelId, models);
}

export function translateEffortOptions(current: string, labels: EffortLabels, modelId = '', models: ReadonlyArray<CatalogModelLike> = []): SelectOption[] {
	const options: SelectOption[] = [{ value: '', label: labels.auto }];
	const wantedId = trimStr(modelId);
	const chosen = wantedId === '' ? undefined : models.find((m) => trimStr(m?.id) === wantedId);
	for (const level of chosen === undefined ? catalogEfforts(models) : modelEfforts(chosen)) {
		options.push({ value: level, label: labels.level(level) });
	}
	const wanted = trimStr(current).toLowerCase();
	if (wanted !== '' && !options.some((o) => o.value === wanted)) options.push({ value: wanted, label: labels.level(wanted) });
	return options;
}
