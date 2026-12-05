import type { AccountModelDisplayItem } from '../../common/account-models.ts';
import type { AccountPoolData, ManagedAccount } from '../../common/pool-types.ts';
import type { QuotaFamily } from '../../common/quota-bench.ts';
import { effortLabel } from '../../common/reasoning.ts';
import type { WarmupAccountState } from '../../common/warmup-types.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { uiIcon } from '../icons.ts';
import { h } from '../react.ts';
import { Button } from '../ui/Button.ts';
import { Spinner } from '../ui/Spinner.ts';
import { formatQuotaWindow } from './QuotaPanel.ts';
import { BTN_SM_22, BTN_SM_22_CTR, busyContent, ELLIPSIS } from './helpers.ts';
import { renderInlineEditor } from './inline-editor.ts';

export interface AccountsPanelHandlers {
	moveAccount: (accId: string, delta: number) => Promise<void>;
	setActiveAccount: (id: string, family?: QuotaFamily) => Promise<void>;
	beginReauth?: (acc: ManagedAccount) => Promise<void>;
	removeAccount: (id: string, alias: string) => Promise<void>;
	toggleAccountEnabled: (acc: ManagedAccount) => Promise<void>;
	refreshQuota: (id?: string) => Promise<void>;
	warmupAccount: (id?: string) => Promise<void>;
	saveProxy: (id: string) => Promise<void>;
	saveAlias: (id: string) => Promise<void>;
	clearCooldown: (id?: string, family?: QuotaFamily) => Promise<void>;
}

const ACTIONS_STYLE = { display: 'flex', gap: '4px', alignItems: 'center', flexWrap: 'wrap', maxWidth: '100%', flexShrink: 0 } as const;
const REMOVE_BTN = { padding: '1px 6px', fontSize: '11px', height: '22px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' } as const;
const MODELS_BOX = { marginTop: '6px', paddingTop: '6px', borderTop: '1px solid var(--agy-border-box)' } as const;
const MODELS_HEAD = { color: 'var(--agy-text-secondary)', marginBottom: '6px', fontWeight: 600, fontSize: '11px' } as const;
const MODEL_LEFT = { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, flexWrap: 'wrap', flex: '1 1 140px' } as const;
const MODEL_LABEL = { ...ELLIPSIS, fontWeight: 500, color: 'var(--agy-text-primary)', maxWidth: '100%' } as const;
const MODEL_EFFORT = { color: 'var(--agy-text-tertiary)', fontSize: '10px' } as const;
const MODEL_RIGHT = { display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 } as const;
const MODEL_RESET = { color: 'var(--agy-text-tertiary)', fontSize: '10.5px' } as const;
const PCT_LOW = { color: 'var(--agy-quota-low-text)', fontWeight: 700 } as const;
const PCT_MED = { color: 'var(--agy-quota-med-text)', fontWeight: 700 } as const;
const PCT_HIGH = { color: 'var(--agy-quota-high-text)', fontWeight: 700 } as const;
const WARMUP_BASE = { display: 'flex', alignItems: 'center', gap: '5px', margin: '2px 0 5px 0', padding: '3px 7px', borderRadius: '6px', fontSize: '10.5px', fontWeight: 600, wordBreak: 'break-word' } as const;
const WARMUP_TONES = {
	failed: { ...WARMUP_BASE, color: 'var(--agy-quota-low-text)', background: 'var(--agy-quota-low-bg)', border: '1px solid var(--agy-quota-low-border)' },
	ok: { ...WARMUP_BASE, color: 'var(--agy-quota-high-text)', background: 'var(--agy-quota-high-bg)', border: '1px solid var(--agy-quota-high-border)' },
	skipped: { ...WARMUP_BASE, color: 'var(--agy-text-secondary)', background: 'var(--agy-bg-subbox)', border: '1px solid var(--agy-border-box)' },
} as const;

export function renderActionButtons(t: Translator, acc: ManagedAccount, ctx: {
	isEditingProxy: boolean; isAuthRequired: boolean; isSyncing: boolean; isWarming: boolean; isWarmupQueued?: boolean;
	displayAlias: string; showRemove: boolean; pool: AccountPoolData | undefined; loadingAction: string | null;
	accountActionBusy: (acc: ManagedAccount, action: string) => boolean; handlers: AccountsPanelHandlers; setEditingProxyId: (id: string | null) => void;
}): unknown {
	const { isEditingProxy, isAuthRequired, isSyncing, isWarming, isWarmupQueued = false, displayAlias, showRemove, pool, loadingAction, accountActionBusy, handlers, setEditingProxyId } = ctx;
	const toggleLabel = t(acc.enabled ? 'account.disable' : 'account.enable');
	return h('div', { className: 'agy-card-actions', style: ACTIONS_STYLE },
		h(Button, { variant: acc.enabled ? 'default' : 'primary', size: 'sm', className: 'agy-btn', style: BTN_SM_22, title: t(acc.enabled ? 'account.disableTitle' : 'account.enableTitle'), disabled: accountActionBusy(acc, 'enable'), onClick: () => void handlers.toggleAccountEnabled(acc) },
			...busyContent(loadingAction === `enable:${acc.id}`, toggleLabel, uiIcon('power', 10, acc.enabled ? 'var(--agy-text-secondary)' : '#ffffff'), toggleLabel)),
		h(Button, { variant: 'default', size: 'sm', className: 'agy-btn', style: BTN_SM_22_CTR, title: t('account.syncTitle'), disabled: isSyncing, onClick: () => void handlers.refreshQuota(acc.id) },
			...busyContent(isSyncing, t('account.syncing'), uiIcon('refresh', 10), t('account.sync'))),
		handlers.beginReauth ? h(Button, { variant: isAuthRequired ? 'primary' : 'default', size: 'sm', className: 'agy-btn', style: BTN_SM_22, title: t('account.reauthTitle'), disabled: accountActionBusy(acc, 'reauth'), onClick: () => void handlers.beginReauth!(acc) },
			...busyContent(loadingAction === `reauth:${acc.id}`, t('account.reauthing'), uiIcon('externalLink', 10, isAuthRequired ? '#ffffff' : 'var(--agy-text-secondary)'), t('account.reauth'))) : null,
		acc.enabled && !isAuthRequired ? h(Button, { variant: 'default', size: 'sm', className: 'agy-btn', style: BTN_SM_22_CTR, title: t(isWarmupQueued ? 'account.warmupQueuedTitle' : 'account.warmupTitle'), disabled: isWarming || isWarmupQueued, onClick: () => void handlers.warmupAccount(acc.id) },
			...(isWarming ? [Spinner(), t('account.warmingUp')] : isWarmupQueued ? [uiIcon('flame', 10, 'var(--agy-text-tertiary)'), ` ${t('account.warmupQueued')}`] : [uiIcon('flame', 10, 'var(--agy-status-warm, #f97316)'), ` ${t('account.warmup')}`])) : null,
		h(Button, { variant: isEditingProxy ? 'primary' : 'default', size: 'sm', className: 'agy-btn', style: BTN_SM_22, title: acc.proxyUrl || pool?.systemProxy || t('proxy.placeholder'), disabled: accountActionBusy(acc, 'proxy'), onClick: () => setEditingProxyId(isEditingProxy ? null : acc.id) }, uiIcon('globe', 10), ` ${t('proxy.button')}`),
		showRemove ? h(Button, { variant: 'danger', size: 'sm', className: 'agy-btn', style: REMOVE_BTN, title: t('account.removeTitle'), 'aria-label': t('account.removeTitle'), disabled: accountActionBusy(acc, 'remove'), onClick: () => void handlers.removeAccount(acc.id, displayAlias) },
			loadingAction === `remove:${acc.id}` ? Spinner() : uiIcon('trash', 11, 'var(--agy-danger-text)')) : null);
}

export function renderChildModels(t: Translator, childModels: readonly AccountModelDisplayItem[]): unknown {
	return h('div', { style: MODELS_BOX },
		h('div', { style: MODELS_HEAD }, `${t('account.models')} (${childModels.length})`),
		childModels.map((m) => {
			const pct = typeof m.remainingFraction === 'number' ? Math.round(m.remainingFraction * 100) : null;
			const w = formatQuotaWindow(t, m.resetTime);
			const effortTag = m.efforts.length > 0 ? m.efforts.map(effortLabel).join('/') : '';
			const title = `[${m.familyLabel}] ${m.name}`;
			return h('div', { key: `${m.family}-${m.id}`, className: 'agy-submodel-row' },
				h('div', { key: 'left', style: MODEL_LEFT },
					h('span', { key: 'label', style: MODEL_LABEL, title }, title),
					effortTag ? h('span', { key: 'efforts', style: MODEL_EFFORT }, effortTag) : null),
				h('div', { key: 'right', style: MODEL_RIGHT },
					pct !== null ? h('span', { key: 'pct', style: pct <= 20 ? PCT_LOW : pct <= 50 ? PCT_MED : PCT_HIGH }, `${pct}%`) : null,
					w.resetText ? h('span', { key: 'reset', style: MODEL_RESET }, `↻ ${w.resetText}`) : null));
		}));
}

export function renderAliasEditor(
	t: Translator, acc: ManagedAccount, aliasInputs: Record<string, string>, setAliasInputs: (next: Record<string, string>) => void,
	setEditingAliasId: (id: string | null) => void, displayAlias: string,
	accountActionBusy: (acc: ManagedAccount, action: string) => boolean, handlers: AccountsPanelHandlers,
): unknown {
	return renderInlineEditor(t, {
		key: 'alias-body', value: aliasInputs[acc.id] ?? displayAlias, placeholder: t('account.renamePlaceholder'),
		ariaLabel: t('aria.aliasInput'), saveLabel: t('proxy.save'), cancelLabel: t('cancel'),
		busy: accountActionBusy(acc, 'alias'), onChange: (next) => setAliasInputs({ ...aliasInputs, [acc.id]: next }),
		onSave: () => void handlers.saveAlias(acc.id), onCancel: () => setEditingAliasId(null),
	});
}

export function renderProxyEditor(
	t: Translator, acc: ManagedAccount, pool: AccountPoolData | undefined, proxyInputs: Record<string, string>,
	setProxyInputs: (next: Record<string, string>) => void, setEditingProxyId: (id: string | null) => void,
	accountActionBusy: (acc: ManagedAccount, action: string) => boolean, handlers: AccountsPanelHandlers,
): unknown {
	return renderInlineEditor(t, {
		key: 'proxy-body', value: proxyInputs[acc.id] ?? acc.proxyUrl ?? '',
		placeholder: pool?.systemProxy ? `${t('proxy.placeholder')} (${pool.systemProxy})` : t('proxy.placeholder'),
		ariaLabel: t('aria.proxyInput'), saveLabel: t('proxy.save'), cancelLabel: t('cancel'),
		busy: accountActionBusy(acc, 'proxy'), onChange: (next) => setProxyInputs({ ...proxyInputs, [acc.id]: next }),
		onSave: () => void handlers.saveProxy(acc.id), onCancel: () => setEditingProxyId(null),
	});
}

export function renderCardWarmupNote(t: Translator, state: WarmupAccountState | undefined, inLastRun: boolean): unknown {
	if (!state?.lastStatus || ((state.lastStatus === 'ok' || state.lastStatus === 'skipped') && !inLastRun)) return null;
	const isFailed = state.lastStatus === 'failed', isOk = state.lastStatus === 'ok';
	const rawErr = state.lastError?.trim() ?? '';
	const compactErr = rawErr.length > 76 ? `${rawErr.slice(0, 75)}…` : rawErr;
	const label = isFailed ? (compactErr ? t('warmup.cardFailedWithError', { error: compactErr }) : t('warmup.cardFailed')) : isOk ? t('warmup.cardOk') : t('warmup.cardSkipped', { reason: state.skipReason || '-' });
	const tone = isFailed ? WARMUP_TONES.failed : isOk ? WARMUP_TONES.ok : WARMUP_TONES.skipped;
	return h('div', { key: 'agy-card-warmup-note', className: `agy-card-warmup-note agy-card-warmup-${state.lastStatus}`, title: rawErr || label, style: tone },
		uiIcon(isFailed ? 'alert' : isOk ? 'check' : 'flame', 10, tone.color), h('span', null, label));
}
