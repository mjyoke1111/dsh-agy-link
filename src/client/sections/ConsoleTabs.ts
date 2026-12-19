import { isOrchestratorModel } from '../../common/orchestrator.ts';
import { modelMatches, type AccountPoolData, type ManagedAccount } from '../../common/pool-types.ts';
import type { QuotaFamily } from '../../common/quota-bench.ts';
import { catalogEfforts, geminiCatalogModels, translateEffortOptions, translateModelOptions, type EffortLabels } from '../config-options.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { h } from '../react.ts';
import { isUiVisible, type CatalogModelView, type StatusPayload } from '../status.ts';
import { S } from '../styles.ts';
import { Button } from '../ui/Button.ts';
import { Row, rowCaption } from '../ui/Row.ts';
import { segGroup } from '../ui/SegGroup.ts';
import type { ToastType } from '../ui/Toast.ts';
import { AccountsPanel, type AccountsPanelHandlers } from './AccountsPanel.ts';
import { renderBtwRow } from './BtwSettingsRows.ts';
import { renderPoolWideCatalogRow } from './CatalogRows.ts';
import { EcosystemPanel } from './EcosystemPanel.ts';
import { renderImageRow } from './ImageSettingsRows.ts';
import { ModelsPanel } from './ModelsPanel.ts';
import { renderOrchestratorRows } from './OrchestratorSettingsRows.ts';
import { RuntimeControlsSection, renderImageToolRow, renderSyncCustomizationsRow } from './RuntimeControlsRows.ts';
import { renderHeaderBadgeRow, renderOrchestrationVisibilityRows, renderTranslateVisibilityRows } from './VisibilityRows.ts';
import { warmupConfigRows } from './WarmupConfigRows.ts';
import { WarmupStatusBar } from './WarmupStatusBar.ts';
import { boolRow, COL_10, ROW_BETWEEN_WRAP, ROW_GAP_8_10, SELECT_EFFORT, selectEl } from './helpers.ts';

export type ConsoleTabId = 'accounts' | 'models' | 'features' | 'runtime';
export interface ConsoleTabsProps {
	t: Translator; activeTab: ConsoleTabId; onSelectTab: (tab: ConsoleTabId) => void;
	status: StatusPayload; pool: AccountPoolData | undefined; accounts: ManagedAccount[];
	accountModels?: Readonly<Record<string, ReadonlyArray<CatalogModelView>>>;
	catalogModels: ReadonlyArray<CatalogModelView>; hiddenModelSet: Set<string>; selectedModelSet: Set<string>;
	loadingAction: string | null; effortLabels: EffortLabels; addAccountSection: unknown;
	proxyInputs: Record<string, string>; setProxyInputs: (next: Record<string, string>) => void;
	editingProxyId: string | null; setEditingProxyId: (id: string | null) => void;
	aliasInputs: Record<string, string>; setAliasInputs: (next: Record<string, string>) => void;
	editingAliasId: string | null; setEditingAliasId: (id: string | null) => void;
	expandedModels: Record<string, boolean>; toggleExpand: (accId: string) => void;
	optimisticActiveByFamily: Partial<Record<QuotaFamily, string>>; accountHandlers: AccountsPanelHandlers;
	setCfg: (key: string, value: unknown) => Promise<void>; setMode: (mode: string) => Promise<void>;
	setSelectedModels: (ids: ReadonlyArray<string>) => Promise<void>; setHiddenModels: (ids: ReadonlyArray<string>) => Promise<void>;
	copyImageCommand: () => void; showToast: (text: string, type?: ToastType) => void;
}

const POOL_HEAD_ROW = { ...ROW_BETWEEN_WRAP, padding: '0 2px' } as const;
const POOL_HEAD_TEXT = { fontWeight: 700, fontSize: '12.5px', color: 'var(--agy-text-primary)' } as const;
const DIVIDER_TOP = { borderTop: '1px solid var(--agy-border-divider)', paddingTop: '8px' } as const;
const CODE_STYLE = { fontSize: '11px', color: 'var(--agy-text-secondary)', wordBreak: 'break-word' } as const;
const COL_ROOT = { display: 'flex', flexDirection: 'column' } as const;
const EXCLUDE_EXEC = { imageTool: true, syncCustomizations: true } as const;

const sectionCard = (key: string, title: string, children: unknown[], rightHead?: unknown): unknown =>
	h('div', { key, style: S.sectionCard }, h('div', { style: S.sectionCardHead }, h('span', { style: S.sectionCardTitle }, title), rightHead ?? null), ...children);

function visibleModelCount(catalog: ReadonlyArray<CatalogModelView>, hidden: Set<string>, selected: Set<string>): number {
	if (catalog.length === 0) return 0;
	const selArr = selected.size === 0 ? null : Array.from(selected);
	let n = 0;
	for (const m of catalog) if (!hidden.has(m.id) && (selArr === null || selArr.some((w) => modelMatches(w, m.id)))) n++;
	return n;
}

export function renderConsoleTabBar({ t, activeTab, onSelectTab, accountCount, visibleModels, totalModels }: {
	t: Translator; activeTab: ConsoleTabId; onSelectTab: (tab: ConsoleTabId) => void;
	accountCount: number; visibleModels: number; totalModels: number;
}): unknown {
	const tabs: Array<{ id: ConsoleTabId; label: string; badge?: string }> = [
		{ id: 'accounts', label: t('tab.accounts'), badge: String(accountCount) },
		{ id: 'models', label: t('tab.models'), ...(totalModels > 0 ? { badge: `${visibleModels}/${totalModels}` } : {}) },
		{ id: 'features', label: t('tab.features') },
		{ id: 'runtime', label: t('tab.runtime') },
	];
	return h('div', { className: 'agy-console-tabs', role: 'tablist', 'aria-label': t('console.title'), style: S.tabBar },
		...tabs.map((tab, idx) => {
			const active = activeTab === tab.id;
			const onKeyDown = (e: { key?: string; preventDefault?: () => void; currentTarget?: unknown }) => {
				const nextIdx = e.key === 'ArrowRight' ? (idx + 1) % tabs.length : e.key === 'ArrowLeft' ? (idx - 1 + tabs.length) % tabs.length : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
				if (nextIdx === null) return;
				e.preventDefault?.();
				const nextId = tabs[nextIdx]!.id;
				onSelectTab(nextId);
				(e.currentTarget as { parentElement?: { querySelector?: (sel: string) => { focus?: () => void } | null } } | null)?.parentElement?.querySelector?.(`[data-tab="${nextId}"]`)?.focus?.();
			};
			return h('button', {
				key: tab.id, id: `agy-tab-${tab.id}`, type: 'button', role: 'tab', 'aria-selected': active,
				'aria-controls': `agy-tabpanel-${tab.id}`, tabIndex: active ? 0 : -1, 'data-tab': tab.id, title: tab.label,
				style: active ? S.tabBtnActive : S.tabBtn, onClick: () => onSelectTab(tab.id), onKeyDown,
			}, h('span', { className: 'agy-console-tab-label' }, tab.label), tab.badge !== undefined ? h('span', { className: 'agy-console-tab-count', style: S.tabCount }, tab.badge) : null);
		}));
}

function renderAccountsTab(p: ConsoleTabsProps): unknown {
	const { t, status, pool, accounts, loadingAction, setCfg, setMode } = p;
	return h('div', { style: COL_10 },
		p.addAccountSection,
		h('div', { style: POOL_HEAD_ROW },
			h('span', { style: POOL_HEAD_TEXT }, t('account.poolHeading', { count: accounts.length })),
			h(WarmupStatusBar, { t, warmupState: status.warmupState ?? null, accounts })),
		h(AccountsPanel, {
			t, pool, accounts, accountModels: p.accountModels, loadingAction,
			quotaRefreshing: status.quotaRefreshing ?? [], warmupState: status.warmupState ?? null,
			proxyInputs: p.proxyInputs, setProxyInputs: p.setProxyInputs, editingProxyId: p.editingProxyId, setEditingProxyId: p.setEditingProxyId,
			aliasInputs: p.aliasInputs, setAliasInputs: p.setAliasInputs, editingAliasId: p.editingAliasId, setEditingAliasId: p.setEditingAliasId,
			expandedModels: p.expandedModels, toggleExpand: p.toggleExpand, optimisticActiveByFamily: p.optimisticActiveByFamily, handlers: p.accountHandlers,
		}),
		sectionCard('pool-schedule', t('section.poolSchedule'), [
			h(Row, { key: 'pool-mode', left: rowCaption(t('pool.label')), right: segGroup([h(Button, { variant: 'segActive', onClick: () => void setMode('sequential') }, t('pool.sequential'))]) }),
			boolRow(p, 'autoWarmup', 'config.autoWarmup', 'config.autoWarmupDesc', status.autoWarmup === true, 'auto-warmup'),
			...warmupConfigRows({ t, status, loadingAction, setCfg }),
		]));
}

function renderModelsTab(p: ConsoleTabsProps): unknown {
	const { t, status, catalogModels, hiddenModelSet, selectedModelSet, loadingAction, setCfg, effortLabels } = p;
	const showOrch = isUiVisible(status, 'showOrchestration');
	const visibleCatalog = showOrch ? catalogModels : catalogModels.filter((m) => !isOrchestratorModel(m.id));
	const value = status.defaultEffort;
	const levels = catalogEfforts(catalogModels);
	const configured = (value ?? '').trim().toLowerCase();
	const shown = configured !== '' && !levels.includes(configured) ? [...levels, configured] : levels;
	const effortBusy = loadingAction === 'config:defaultEffort';
	return h('div', { style: COL_10 },
		sectionCard('model-catalog', t('section.modelCatalog'), [
			renderPoolWideCatalogRow({ t, status, loadingAction, setCfg }),
			h('div', { key: 'div', style: DIVIDER_TOP },
				h(ModelsPanel, { t, catalogModels: visibleCatalog, hiddenModelSet, selectedModelSet, loadingAction, setSelectedModels: p.setSelectedModels, setHiddenModels: p.setHiddenModels })),
		]),
		sectionCard('thinking-orch', t('section.thinkingOrchestrator'), [
			h(Row, {
				key: 'default-effort', left: rowCaption(t('config.defaultEffort'), t('config.defaultEffortDesc')),
				right: segGroup([
					h(Button, { variant: value === '' ? 'segActive' : 'seg', disabled: effortBusy, onClick: () => void setCfg('defaultEffort', '') }, t('effort.auto')),
					...shown.map((level) => h(Button, { key: level, variant: value === level ? 'segActive' : 'seg', disabled: effortBusy, onClick: () => void setCfg('defaultEffort', level) }, effortLabels.level(level))),
				]),
			}),
			...(showOrch ? renderOrchestratorRows(t, status, visibleCatalog, loadingAction, setCfg, effortLabels) : []),
		]));
}

function renderFeaturesTab(p: ConsoleTabsProps): unknown {
	const { t, status, catalogModels, loadingAction, setCfg, effortLabels } = p;
	const tslModel = status.translateModel ?? '';
	const tslEffort = status.translateEffort ?? '';
	const tslBusy = loadingAction === 'config:autoTranslate';
	return h('div', { style: COL_10 },
		sectionCard('translation', t('section.translation'), [
			h(Row, {
				key: 'auto-tsl', style: ROW_GAP_8_10, left: rowCaption(t('config.autoTranslate'), t('config.autoTranslateDesc')),
				right: h('div', { style: S.cfgRowRight },
					segGroup([
						h(Button, { variant: status.autoTranslate === true ? 'segActive' : 'seg', disabled: tslBusy, onClick: () => void setCfg('autoTranslate', true) }, t('config.on')),
						h(Button, { variant: status.autoTranslate !== true ? 'segActive' : 'seg', disabled: tslBusy, onClick: () => void setCfg('autoTranslate', false) }, t('config.off')),
					]),
					selectEl(tslModel, translateModelOptions(tslModel, geminiCatalogModels(catalogModels), t('config.translateModelAuto')), loadingAction === 'config:translateModel', (v) => void setCfg('translateModel', v), t('config.translateModel'), t('config.translateModelDesc')),
					selectEl(tslEffort, translateEffortOptions(tslEffort, effortLabels, tslModel, catalogModels), loadingAction === 'config:translateEffort', (v) => void setCfg('translateEffort', v), t('config.translateEffort'), t('config.translateEffortDesc'), SELECT_EFFORT)),
			}),
			...renderTranslateVisibilityRows({ t, status, loadingAction, setCfg }),
		]),
		sectionCard('image-gen', t('section.imageGen'), [renderImageRow(t, status, catalogModels, loadingAction, setCfg, p.copyImageCommand, effortLabels), renderImageToolRow({ t, status, loadingAction, setCfg })]),
		sectionCard('btw', t('section.btw'), [renderBtwRow(t, status, catalogModels, loadingAction, setCfg, effortLabels)]),
		sectionCard('slash-commands', t('section.slashCommands'), [
			h(Row, { key: 'slash-direct', left: rowCaption(t('slash.directTitle'), t('slash.directDesc')), right: h('code', { style: CODE_STYLE }, t('slash.directList')) }),
			h(Row, { key: 'slash-meta', left: rowCaption(t('slash.metaTitle'), t('slash.metaDesc')), right: h('code', { style: CODE_STYLE }, t('slash.metaList')) }),
		]),
		sectionCard('ui-display', t('section.uiDisplay'), [renderHeaderBadgeRow({ t, status, loadingAction, setCfg }), ...renderOrchestrationVisibilityRows({ t, status, loadingAction, setCfg })]));
}

function renderRuntimeTab(p: ConsoleTabsProps): unknown {
	const { t, status, loadingAction, setCfg, showToast } = p;
	return h('div', { style: COL_10 },
		sectionCard('execution', t('section.execution'), [h(RuntimeControlsSection, { t, status, loadingAction, setCfg, exclude: EXCLUDE_EXEC })]),
		sectionCard('ecosystem', t('section.ecosystem'), [
			renderSyncCustomizationsRow({ t, status, loadingAction, setCfg }),
			h(EcosystemPanel, { t, currentAgent: status.agent ?? '', loadingAction, setCfg, showToast, defaultExpanded: true }),
		]));
}

const TAB_RENDERERS: Record<ConsoleTabId, (p: ConsoleTabsProps) => unknown> = {
	accounts: renderAccountsTab, models: renderModelsTab, features: renderFeaturesTab, runtime: renderRuntimeTab,
};

export function renderConsoleTabContent(p: ConsoleTabsProps): unknown {
	return h('div', { style: COL_ROOT },
		renderConsoleTabBar({ t: p.t, activeTab: p.activeTab, onSelectTab: p.onSelectTab, accountCount: p.accounts.length, visibleModels: visibleModelCount(p.catalogModels, p.hiddenModelSet, p.selectedModelSet), totalModels: p.catalogModels.length }),
		h('div', { role: 'tabpanel', id: `agy-tabpanel-${p.activeTab}`, 'aria-labelledby': `agy-tab-${p.activeTab}`, tabIndex: 0 }, (TAB_RENDERERS[p.activeTab] ?? renderAccountsTab)(p)));
}
