import type { AccountPoolData } from '../../common/pool-types.ts';
import type { QuotaFamily } from '../../common/quota-bench.ts';
import { effortLabel } from '../../common/reasoning.ts';
import { win, WRITE_TIMEOUT_MS } from '../api.ts';
import { type EffortLabels } from '../config-options.ts';
import { useAccounts } from '../hooks/useAccounts.ts';
import { useAuthFlow } from '../hooks/useAuthFlow.ts';
import { useConfig } from '../hooks/useConfig.ts';
import { useAgyTranslation, type LocaleLike, type Translator } from '../hooks/useTranslation.ts';
import { agyIcon, uiIcon } from '../icons.ts';
import { h, useEffect, useMemo, useRef, useState } from '../react.ts';
import { acquireOverlaySuspend, isScrollActive } from '../scroll-guard.ts';
import { useAgyStatus } from '../status.ts';
import { S } from '../styles.ts';
import { Button } from '../ui/Button.ts';
import { Spinner } from '../ui/Spinner.ts';
import { Toast, type ToastNotice, type ToastType } from '../ui/Toast.ts';
import { renderConsoleTabContent, type ConsoleTabId } from './ConsoleTabs.ts';
import { IMAGE_CLI_SAMPLE } from './ImageSettingsRows.ts';
import { busyContent, COL_8, ROW_BETWEEN_WRAP, ROW_GAP_8 } from './helpers.ts';

let rememberedConsoleTab: ConsoleTabId = 'accounts';
const BUSY_TIMEOUT_MS = WRITE_TIMEOUT_MS + 5_000;
export function resetConsoleTabForTest(): void { rememberedConsoleTab = 'accounts'; }
export interface SettingsSectionProps { isModal?: boolean; onClose?: () => void; }

const LOADING_STYLE = { ...S.container!, minHeight: '120px', display: 'flex', alignItems: 'center', justifyContent: 'center' } as const;
const BRAND_ROW = { display: 'flex', alignItems: 'center', gap: '8px' } as const;
const BRAND_TITLE = { fontWeight: 700, fontSize: '14px', color: 'var(--agy-text-primary)' } as const;
const HEADER_ACTIONS = { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap', maxWidth: '100%' } as const;
const HEADER_BTN = { gap: '4px', height: '24px', padding: '2px 8px', fontSize: '11.5px' } as const;
const FORM_COL = { ...COL_8, marginBottom: '12px' } as const;
const TOKEN_AREA = { ...S.input, minHeight: '68px', resize: 'vertical', fontFamily: 'monospace', fontSize: '11px' } as const;
const GAP_4 = { gap: '4px' } as const, GAP_4_FLEX = { display: 'flex', gap: '4px' } as const, MB_8 = { marginBottom: '8px' } as const;
const MODE_TAB_BTN = { height: '22px', fontSize: '11px', padding: '1px 8px' } as const;
const ADD_HEAD = { ...ROW_BETWEEN_WRAP, marginBottom: '12px' } as const;
const ADD_TITLE = { fontWeight: 700, fontSize: '13.5px', display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--agy-text-primary)' } as const;
const FAIL_MSG = { ...S.muted!, color: 'var(--agy-danger-text)', marginTop: '8px', display: 'flex', alignItems: 'center', gap: '5px', fontWeight: 600 } as const;
const WAIT_ROW = { display: 'flex', alignItems: 'center', color: 'var(--agy-text-secondary)', marginBottom: '8px', lineHeight: 1.5, fontSize: '12px' } as const;
const MANUAL_LINK = { color: 'var(--dsw-alias-state-business-primary, #2563eb)', textDecoration: 'underline', fontSize: '12px', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '4px' } as const;
const PASTE_HINT = { color: 'var(--agy-text-tertiary)', marginBottom: '6px', fontSize: '11px', fontWeight: 500 } as const;

function useBusyAction(): [string | null, (value: string | null) => void] {
	const [loadingAction, setLoadingAction] = useState<string | null>(null);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(() => () => { if (timerRef.current !== null) clearTimeout(timerRef.current); }, []);
	const set = (value: string | null): void => {
		setLoadingAction(value);
		if (timerRef.current !== null) clearTimeout(timerRef.current);
		timerRef.current = value === null ? null : setTimeout(() => { timerRef.current = null; setLoadingAction(null); }, BUSY_TIMEOUT_MS);
	};
	return [loadingAction, set];
}

function useConsoleToast() {
	const [toast, setToast] = useState<ToastNotice | null>(null);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(() => () => { if (timerRef.current !== null) clearTimeout(timerRef.current); }, []);
	const showToast = (text: string, type: ToastType = 'info') => {
		setToast({ text, type, id: Date.now() });
		if (timerRef.current !== null) clearTimeout(timerRef.current);
		timerRef.current = setTimeout(() => { timerRef.current = null; setToast((prev) => (prev?.text === text ? null : prev)); }, 6000);
	};
	return { toast, clearToast: () => setToast(null), showToast };
}

const effortLabels = (t: Translator): EffortLabels => ({
	auto: t('config.translateEffortAuto'),
	level: (id: string) => { const k = ('effort.' + id) as Parameters<Translator>[0]; const v = t(k); return v === k ? effortLabel(id) : v; },
});

function renderHeader(
	t: Translator, isAuthed: boolean, addingAccount: boolean, isBusy: boolean, isWarmupAllBusy: boolean, isRefreshAllBusy: boolean,
	actions: { onAdd: () => void; onWarmupAll: () => void; onRefreshAll: () => void },
): unknown {
	return h('div', { style: S.headerCard },
		h('div', { style: BRAND_ROW }, agyIcon(18), h('span', { style: BRAND_TITLE }, 'Antigravity'), h('span', { style: isAuthed ? S.badgeReady : S.badgeUnready }, t(isAuthed ? 'status.ready' : 'status.needsAuth'))),
		h('div', { className: 'agy-header-actions', style: HEADER_ACTIONS },
			!addingAccount ? h(Button, { variant: 'primary', size: 'sm', className: 'agy-btn', style: HEADER_BTN, onClick: actions.onAdd }, uiIcon('plus', 12, '#ffffff'), ` ${t('account.add')}`) : null,
			h(Button, { variant: 'default', size: 'sm', className: 'agy-btn', style: HEADER_BTN, disabled: isBusy || isWarmupAllBusy, onClick: actions.onWarmupAll },
				...busyContent(isWarmupAllBusy, t('header.warmingUp'), uiIcon('flame', 12, '#f97316'), t('header.warmup'))),
			h(Button, { variant: 'default', size: 'sm', className: 'agy-btn', style: HEADER_BTN, disabled: isBusy || isRefreshAllBusy, onClick: actions.onRefreshAll },
				...busyContent(isRefreshAllBusy, t('header.refreshing'), uiIcon('refresh', 12, 'var(--agy-text-btn)'), t('header.refreshQuota')))));
}

function renderAddAccountSection(t: Translator, auth: ReturnType<typeof useAuthFlow>, pool: AccountPoolData | undefined, isBusy: boolean, loadingAction: string | null): unknown {
	if (!auth.addingAccount) return null;
	const { flowActive, flowPhase, poolAuth, importMode } = auth;
	const cancelBtn = h(Button, { variant: 'default', className: 'agy-btn', onClick: () => void auth.handleCancelAddAccount() }, t('cancel'));
	const body = flowActive
		? h('div', null,
			h('div', { style: WAIT_ROW }, Spinner(), t(flowPhase === 'exchanging' ? 'auth.exchanging' : 'auth.waiting')),
			poolAuth?.url ? h('div', { style: MB_8 }, h('a', { href: poolAuth.url, target: '_blank', style: MANUAL_LINK }, uiIcon('externalLink', 12, 'currentColor'), t('auth.openManual'))) : null,
			h('div', { style: PASTE_HINT }, t('auth.pasteHint')),
			h('div', { style: ROW_GAP_8 },
				h('input', { style: S.input, value: auth.authCodeInput, placeholder: t('auth.codePlaceholder'), 'aria-label': t('aria.authCodeInput'), onChange: (e: { target: { value: string } }) => auth.setAuthCodeInput(e.target.value) }),
				h(Button, { variant: 'primary', className: 'agy-btn', style: GAP_4, disabled: isBusy || !auth.authCodeInput.trim(), onClick: () => void auth.handleCompleteAddAccount() },
					...busyContent(loadingAction === 'pool:completeAdd', t('auth.activating'), uiIcon('check', 12, '#ffffff'), t('auth.activate'))),
				cancelBtn))
		: h('div', null,
			h('div', { style: FORM_COL },
				importMode ? h('textarea', { style: TOKEN_AREA, value: auth.tokenInput, placeholder: t('auth.tokenPlaceholder'), 'aria-label': t('auth.tokenPlaceholder'), onChange: (e: { target: { value: string } }) => auth.setTokenInput(e.target.value) }) : null,
				h('input', { style: S.input, value: auth.aliasInput, placeholder: t('account.aliasPlaceholder'), 'aria-label': t('aria.aliasInput'), onChange: (e: { target: { value: string } }) => auth.setAliasInput(e.target.value) }),
				h('input', { style: S.input, value: auth.addProxyInput, placeholder: pool?.systemProxy ? `${t('account.proxyPlaceholder')} (${pool.systemProxy})` : t('account.proxyPlaceholder'), 'aria-label': t('aria.proxyInput'), onChange: (e: { target: { value: string } }) => auth.setAddProxyInput(e.target.value) })),
			h('div', { style: ROW_GAP_8 },
				importMode
					? h(Button, { variant: 'primary', className: 'agy-btn', style: GAP_4, disabled: isBusy || !auth.tokenInput.trim(), onClick: () => void auth.handleImportToken() },
						...busyContent(loadingAction === 'pool:importToken', t('auth.importingToken'), uiIcon('arrowDown', 12, '#ffffff'), t('auth.importToken')))
					: h(Button, { variant: 'primary', className: 'agy-btn', style: GAP_4, disabled: isBusy, onClick: () => void auth.handleBeginAddAccount() },
						...busyContent(loadingAction === 'pool:beginAdd', t('auth.openingBrowser'), uiIcon('externalLink', 12, '#ffffff'), t('auth.openBrowser'))),
				cancelBtn),
			!importMode && flowPhase === 'failed' ? h('div', { style: FAIL_MSG }, uiIcon('alert', 12, 'var(--agy-danger-text)'), auth.safeMessage(poolAuth?.code)) : null);
	return h('div', { style: S.authModal, role: 'group', 'aria-label': t('account.add') },
		h('div', { style: ADD_HEAD },
			h('div', { style: ADD_TITLE }, uiIcon('plus', 13, 'var(--agy-btn-primary-bg)'), t('account.add')),
			!flowActive ? h('div', { style: GAP_4_FLEX },
				h(Button, { variant: !importMode ? 'primary' : 'default', size: 'sm', className: 'agy-btn', style: MODE_TAB_BTN, onClick: () => auth.setImportMode(false) }, t('auth.browserTab')),
				h(Button, { variant: importMode ? 'primary' : 'default', size: 'sm', className: 'agy-btn', style: MODE_TAB_BTN, onClick: () => auth.setImportMode(true) }, t('auth.tokenTab'))) : null),
		body);
}

export function createSettingsSection(locale: LocaleLike): (props?: SettingsSectionProps) => unknown {
	return function AgySettingsSection(props?: SettingsSectionProps): unknown {
		const t = useAgyTranslation(locale);
		const { status, refresh } = useAgyStatus();
		const { toast, clearToast, showToast } = useConsoleToast();
		const [loadingAction, setLoadingAction] = useBusyAction();
		const [proxyInputs, setProxyInputs] = useState<Record<string, string>>({});
		const [editingProxyId, setEditingProxyId] = useState<string | null>(null);
		const [aliasInputs, setAliasInputs] = useState<Record<string, string>>({});
		const [editingAliasId, setEditingAliasId] = useState<string | null>(null);
		const [expandedModels, setExpandedModels] = useState<Record<string, boolean>>({});
		const [optimisticActiveByFamily, setOptimisticActiveByFamily] = useState<Partial<Record<QuotaFamily, string>>>({});
		const [activeTab, setActiveTabState] = useState<ConsoleTabId>(() => rememberedConsoleTab);
		const selectTab = (tab: ConsoleTabId): void => { rememberedConsoleTab = tab; setActiveTabState(tab); };
		const isOverlay = props?.isModal !== false;
		useEffect(() => (isOverlay ? acquireOverlaySuspend() : undefined), [isOverlay]);
		const [, setTimeTick] = useState(0);
		useEffect(() => {
			const timer = setInterval(() => { if (!isScrollActive()) setTimeTick((n) => n + 1); }, 30_000);
			(timer as unknown as { unref?: () => void })?.unref?.();
			return () => clearInterval(timer);
		}, []);
		const hiddenModelSet = useMemo(() => new Set(status?.hiddenModels ?? []), [status?.hiddenModels]);
		const selectedModelSet = useMemo(() => new Set(status?.selectedModels ?? []), [status?.selectedModels]);
		const auth = useAuthFlow({ status, refresh, showToast, setLoadingAction, t });
		const config = useConfig({ status, refresh, showToast, setLoadingAction, t });
		const accountActions = useAccounts({ status, refresh, showToast, setLoadingAction, t, proxyInputs, setEditingProxyId, aliasInputs, setEditingAliasId, setOptimisticActiveByFamily });
		if (status === null) return h('div', { style: LOADING_STYLE }, h('span', { style: S.muted }, Spinner(), t('status.loading')));
		const pool = status.pool, accounts = pool?.accounts ?? [];
		const copyImageCommand = (): void => {
			const clip = win.navigator?.clipboard;
			if (!clip?.writeText) { showToast(t('config.imageCopyFailed'), 'warn'); return; }
			void clip.writeText(IMAGE_CLI_SAMPLE).then(() => showToast(t('config.imageCopied'), 'success')).catch(() => showToast(t('config.imageCopyFailed'), 'warn'));
		};
		return h('div', { className: 'agy-console', style: S.container },
			renderHeader(t, status.auth?.phase === 'ok' || accounts.length > 0, auth.addingAccount, loadingAction !== null,
				loadingAction === 'warmup:all' || (status.warmupState?.running === true && status.warmupState.scope === 'all'),
				loadingAction === 'refresh:all' || status.quotaRefreshAll === true,
				{ onAdd: () => { selectTab('accounts'); auth.setAddingAccount(true); }, onWarmupAll: () => void accountActions.warmupAccount(), onRefreshAll: () => void accountActions.refreshQuota() }),
			h(Toast, { toast, onClose: clearToast, t }),
			renderConsoleTabContent({
				t, activeTab, onSelectTab: selectTab, status, pool, accounts, accountModels: status.accountModels,
				catalogModels: status.catalogModels ?? [], hiddenModelSet, selectedModelSet, loadingAction, effortLabels: effortLabels(t),
				addAccountSection: renderAddAccountSection(t, auth, pool, loadingAction !== null, loadingAction),
				proxyInputs, setProxyInputs, editingProxyId, setEditingProxyId, aliasInputs, setAliasInputs, editingAliasId, setEditingAliasId,
				expandedModels, toggleExpand: (id) => setExpandedModels((p) => ({ ...p, [id]: !p[id] })), optimisticActiveByFamily,
				accountHandlers: { ...accountActions, beginReauth: auth.handleBeginReauth },
				setCfg: config.setCfg, setMode: config.setMode, setSelectedModels: config.setSelectedModels,
				setHiddenModels: (ids) => config.setCfg('hiddenModels', [...ids]), copyImageCommand, showToast,
			}));
	};
}
