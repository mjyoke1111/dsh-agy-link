import { accountHasFamilyAccess, buildAccountModelRows } from '../../common/account-models.ts';
import { accountHasArgon, argonSharesGoogleGroup, type AccountPlanTier, type AccountPoolData, type ManagedAccount } from '../../common/pool-types.ts';
import { resolveAccountPlanTier } from '../../common/plan-tier.ts';
import { QUOTA_FAMILIES, accountAuthState, isAccountFullyCooling, isFamilyCooling, type AccountAuthState, type QuotaFamily } from '../../common/quota-bench.ts';
import type { WarmupStatusSnapshot } from '../../common/warmup-types.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { uiIcon } from '../icons.ts';
import { h } from '../react.ts';
import type { CatalogModelView } from '../status.ts';
import { S } from '../styles.ts';
import { Button } from '../ui/Button.ts';
import { renderActionButtons, renderAliasEditor, renderCardWarmupNote, renderChildModels, renderProxyEditor, type AccountsPanelHandlers } from './AccountCardParts.ts';
import { renderQuotaUnavailableNote, renderFamilyQuotaBar } from './QuotaPanel.ts';
import { accountDisplayAlias as aliasOf, type AliasTranslator } from './account-alias.ts';
import { resolveFamilyActiveIds, resolveFamilyPinnedIds } from './active-account-ids.ts';
import { renderDuplicateBadge } from './duplicate-badge.ts';
import { BADGE_XS, ELLIPSIS, ROW_BETWEEN_WRAP } from './helpers.ts';

export type { AccountsPanelHandlers };
export interface AccountsPanelProps {
	t: Translator; pool: AccountPoolData | undefined; accounts: ManagedAccount[];
	accountModels?: Readonly<Record<string, ReadonlyArray<CatalogModelView>>>;
	loadingAction: string | null; quotaRefreshing?: readonly string[]; warmupState?: WarmupStatusSnapshot | null;
	proxyInputs: Record<string, string>; setProxyInputs: (next: Record<string, string>) => void;
	editingProxyId: string | null; setEditingProxyId: (id: string | null) => void;
	aliasInputs: Record<string, string>; setAliasInputs: (next: Record<string, string>) => void;
	editingAliasId: string | null; setEditingAliasId: (id: string | null) => void;
	expandedModels: Record<string, boolean>; toggleExpand: (accId: string) => void;
	optimisticActiveId?: string | null; optimisticActiveByFamily?: Partial<Record<QuotaFamily, string>>;
	handlers: AccountsPanelHandlers;
}

const ACTION_URL_RE = /https:\/\/[^\s)\]>.,;"']+/;
const PLAN_BASE = { ...BADGE_XS, padding: '1px 6px', letterSpacing: '0.02em' } as const;
const PLAN_PALETTE: Record<Exclude<AccountPlanTier, 'unknown'>, Record<string, unknown>> = {
	ultra: { ...PLAN_BASE, background: 'rgba(139, 92, 246, 0.14)', color: '#8b5cf6', borderColor: 'rgba(139, 92, 246, 0.4)' },
	pro: { ...PLAN_BASE, background: 'rgba(59, 130, 246, 0.14)', color: '#3b82f6', borderColor: 'rgba(59, 130, 246, 0.4)' },
	free: { ...PLAN_BASE, background: 'var(--agy-bg-subbox)', color: 'var(--agy-text-secondary)', borderColor: 'var(--agy-border-subbox)' },
	enterprise: { ...PLAN_BASE, background: 'rgba(16, 185, 129, 0.14)', color: '#10b981', borderColor: 'rgba(16, 185, 129, 0.4)' },
};
const EMAIL_STYLE = { ...S.badgeTag!, background: 'var(--agy-badge-email-bg)', color: 'var(--agy-badge-email-text)', borderColor: 'var(--agy-badge-email-border)', gap: '4px', fontSize: '11px', padding: '1px 6px', whiteSpace: 'nowrap' } as const;
const PROXY_STYLE = { ...S.badgeTag!, background: 'var(--agy-badge-proxy-bg)', color: 'var(--agy-badge-proxy-text)', borderColor: 'var(--agy-badge-proxy-border)', gap: '4px', fontSize: '10px', padding: '1px 5px' } as const;
const DISABLED_STYLE = { ...BADGE_XS, background: 'var(--agy-bg-subbox)', color: 'var(--agy-text-secondary)', borderColor: 'var(--agy-border-subbox)' } as const;
const AUTH_REVIEW = { ...BADGE_XS, color: 'var(--agy-auth-review-text, #b45309)', borderColor: 'var(--agy-auth-review-border, #fcd34d)', background: 'var(--agy-auth-review-bg, rgba(245, 158, 11, 0.14))', textDecoration: 'none' } as const;
const AUTH_REVIEW_LINK = { ...AUTH_REVIEW, textDecoration: 'underline' } as const;
const AUTH_ERR = { ...BADGE_XS, color: 'var(--agy-status-err, #ef4444)', borderColor: 'var(--agy-auth-err-border, #fca5a5)', background: 'var(--agy-badge-email-bg)', textDecoration: 'none' } as const;
const AUTH_ERR_LINK = { ...AUTH_ERR, textDecoration: 'underline' } as const;
const IDX_PRI_STYLE = { ...S.badgeTag!, fontWeight: 700, fontSize: '10.5px', padding: '1px 5px', background: 'var(--agy-badge-primary-bg)', color: 'var(--agy-badge-primary-text)', borderColor: 'var(--agy-badge-primary-border)' } as const;
const IDX_SEC_STYLE = { ...S.badgeTag!, fontWeight: 700, fontSize: '10.5px', padding: '1px 5px', background: 'var(--agy-badge-tag-bg)', color: 'var(--agy-badge-tag-text)', borderColor: 'var(--agy-badge-tag-border)' } as const;
const MOVE_WRAP = { display: 'inline-flex', gap: '2px', alignItems: 'center' } as const;
const MOVE_BTN = { padding: '1px 4px', fontSize: '10px', lineHeight: 1, height: '18px' } as const;
const TITLE_CLUSTER = { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', minWidth: 0 } as const;
const ALIAS_IDLE = { ...ELLIPSIS, fontWeight: 700, fontSize: '13px', color: 'var(--agy-text-primary)', maxWidth: '100%', cursor: 'text', borderRadius: '4px', padding: '0 3px', margin: '0 -3px', borderBottom: '1px dashed transparent' } as const;
const ALIAS_EDIT = { ...ALIAS_IDLE, borderBottom: '1px dashed var(--agy-text-secondary)' } as const;
const META_STYLE = { display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap', minWidth: 0, paddingLeft: '1px' } as const;
const HEADER_COL = { display: 'flex', flexDirection: 'column', gap: '5px', userSelect: 'none', marginBottom: '8px' } as const;
const COOL_HINT_STYLE = { color: 'var(--agy-status-warn, #f59e0b)', fontWeight: 700 } as const;
const EXPAND_OPEN = { color: 'var(--dsw-alias-state-business-primary, #3b82f6)', padding: '3px 8px', fontSize: '11px', margin: '4px 0 2px 0', gap: '4px' } as const;
const EXPAND_CLOSED = { ...EXPAND_OPEN, color: 'var(--agy-text-secondary)' } as const;
const dotStyle = (c: string) => ({ color: c, background: c, boxShadow: '0 0 0 2px color-mix(in srgb, currentColor 22%, transparent)', marginLeft: '1px' } as const);
const DOT_STYLES = { muted: dotStyle('var(--agy-status-muted, #64748b)'), warn: dotStyle('var(--agy-status-warn, #f59e0b)'), err: dotStyle('var(--agy-status-err, #ef4444)'), ok: dotStyle('var(--agy-status-ok, #10b981)') } as const;
const CARD_BASE = { ...S.card!, cursor: 'default', padding: '10px 14px', marginBottom: '8px' } as const;
const CARD_PINNED = { ...CARD_BASE, borderColor: 'var(--dsw-alias-state-business-primary, #3b82f6)', boxShadow: 'var(--agy-shadow-card-primary)' } as const;
const CARD_PREDICTED = { ...CARD_BASE, borderColor: 'rgba(139, 92, 246, 0.45)' } as const;
const CARD_DISABLED = { ...CARD_BASE, opacity: 0.72 } as const;

interface CardHeaderCtx {
	isPrimary: boolean; isAuthRequired: boolean; authState: AccountAuthState; dotTone: keyof typeof DOT_STYLES;
	isEditingProxy: boolean; isEditingAlias: boolean; isSyncing: boolean; isWarming: boolean; isWarmupQueued: boolean;
	displayAlias: string; accountModelIds?: readonly string[]; accIndex: number; accounts: ManagedAccount[];
	pool: AccountPoolData | undefined; loadingAction: string | null;
	accountActionBusy: (acc: ManagedAccount, action: string) => boolean;
	handlers: AccountsPanelHandlers; setEditingProxyId: (id: string | null) => void; setEditingAliasId: (id: string | null) => void;
}

function resolveCardWarmupState(ws: WarmupStatusSnapshot | null | undefined, loadingAction: string | null, accId: string) {
	const curIdx = ws?.currentAccountId ? ws.activeAccountIds.indexOf(ws.currentAccountId) : -1;
	const accIdx = ws?.running ? ws.activeAccountIds.indexOf(accId) : -1;
	const isWarming = loadingAction === `warmup:${accId}` || (ws?.running === true && (ws.currentAccountId ? ws.currentAccountId === accId : (ws.scope === accId && accIdx >= 0)));
	const isWarmupQueued = !isWarming && ws?.running === true && ws.scope === 'all' && accIdx >= 0 && (curIdx < 0 || accIdx > curIdx);
	const accWarmup = ws?.accountStates?.[accId];
	return { isWarming, isWarmupQueued, accWarmup, unactivated: new Set(accWarmup?.unactivatedWindows ?? []), inLastRun: Boolean(ws?.lastRun?.accounts?.some((a) => a.accountId === accId)) };
}

function renderStatusBadges(t: Translator, acc: ManagedAccount, ctx: CardHeaderCtx): unknown[] {
	const { isAuthRequired, authState } = ctx;
	const tier = resolveAccountPlanTier(acc, ctx.accountModelIds);
	const authLabel = t(authState === 'tos' ? 'status.tosBanned' : authState === 'validation' ? 'status.validationRequired' : authState === 'review' ? 'status.authReview' : 'status.authRequired');
	const authTitle = authState === 'review' ? `${acc.authError || authLabel} · ${t('status.authReviewHint')}` : (acc.authError || authLabel);
	const actionUrl = isAuthRequired ? (acc.authError?.match(ACTION_URL_RE)?.[0] ?? (typeof acc.quotaUnavailable?.actionUrl === 'string' && acc.quotaUnavailable.actionUrl.startsWith('https://') ? acc.quotaUnavailable.actionUrl : undefined)) : undefined;
	const authStyle = authState === 'review' ? (actionUrl ? AUTH_REVIEW_LINK : AUTH_REVIEW) : (actionUrl ? AUTH_ERR_LINK : AUTH_ERR);
	return [
		tier && tier !== 'unknown' ? h('span', { className: `agy-plan-badge agy-plan-${tier}`, title: t(`plan.${tier}` as never), style: PLAN_PALETTE[tier] }, t(`plan.${tier}` as never)) : null,
		acc.email ? h('span', { style: EMAIL_STYLE, title: acc.email }, uiIcon('mail', 10, 'var(--agy-badge-email-text)'), acc.email) : null,
		acc.proxyUrl ? h('span', { style: PROXY_STYLE, title: acc.proxyUrl }, uiIcon('globe', 10, 'var(--agy-badge-proxy-text)'), t('status.proxy')) : null,
		isAuthRequired ? h(actionUrl ? 'a' : 'span', { ...(actionUrl ? { href: actionUrl, target: '_blank', rel: 'noopener noreferrer' } : {}), title: authTitle, style: authStyle }, uiIcon('alert', 10, authStyle.color), authLabel) : null,
		!acc.enabled ? h('span', { style: DISABLED_STYLE, title: t('status.disabled') }, uiIcon('power', 10, 'var(--agy-status-muted, #64748b)'), t('status.disabled')) : null,
		renderDuplicateBadge(t, acc, ctx.accounts),
	];
}

function renderCardHeader(t: Translator, acc: ManagedAccount, ctx: CardHeaderCtx): unknown {
	const { isPrimary, dotTone, displayAlias, accIndex, accounts, handlers, isEditingAlias, setEditingAliasId } = ctx;
	const badges = renderStatusBadges(t, acc, ctx).filter(Boolean);
	return h('div', { className: 'agy-card-header', style: HEADER_COL },
		h('div', { className: 'agy-card-head', style: ROW_BETWEEN_WRAP },
			h('div', { className: 'agy-card-title-cluster', style: TITLE_CLUSTER },
				h('span', { style: isPrimary ? IDX_PRI_STYLE : IDX_SEC_STYLE, title: t('account.priorityTitle', { num: accIndex + 1 }) }, `#${accIndex + 1}`),
				accounts.length > 1 ? h('div', { style: MOVE_WRAP },
					accIndex > 0 ? h(Button, { variant: 'default', size: 'sm', className: 'agy-btn', style: MOVE_BTN, title: t('account.moveUp'), 'aria-label': t('account.moveUp'), onClick: () => void handlers.moveAccount(acc.id, -1) }, uiIcon('arrowUp', 10)) : null,
					accIndex < accounts.length - 1 ? h(Button, { variant: 'default', size: 'sm', className: 'agy-btn', style: MOVE_BTN, title: t('account.moveDown'), 'aria-label': t('account.moveDown'), onClick: () => void handlers.moveAccount(acc.id, 1) }, uiIcon('arrowDown', 10)) : null) : null,
				h('span', { className: 'agy-pulse-dot', style: DOT_STYLES[dotTone] }),
				h('span', {
					className: 'agy-card-alias', style: isEditingAlias ? ALIAS_EDIT : ALIAS_IDLE, title: `${t('account.renameTitle')} · ${displayAlias}`,
					onClick: () => setEditingAliasId(isEditingAlias ? null : acc.id),
					onKeyDown: (e: { key?: string; preventDefault?: () => void }) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault?.(); setEditingAliasId(isEditingAlias ? null : acc.id); } },
					role: 'button', tabIndex: 0,
				}, displayAlias)),
			renderActionButtons(t, acc, {
				isEditingProxy: ctx.isEditingProxy, isAuthRequired: ctx.isAuthRequired, isSyncing: ctx.isSyncing,
				isWarming: ctx.isWarming, isWarmupQueued: ctx.isWarmupQueued, displayAlias, showRemove: accounts.length > 1,
				pool: ctx.pool, loadingAction: ctx.loadingAction, accountActionBusy: ctx.accountActionBusy, handlers, setEditingProxyId: ctx.setEditingProxyId,
			})),
		badges.length > 0 ? h('div', { className: 'agy-card-meta', style: META_STYLE }, ...badges) : null);
}

export function AccountsPanel(props: AccountsPanelProps): unknown {
	const { t, pool, accounts, accountModels, loadingAction, quotaRefreshing = [], warmupState, proxyInputs, setProxyInputs, editingProxyId, setEditingProxyId, aliasInputs, setAliasInputs, editingAliasId, setEditingAliasId, expandedModels, toggleExpand, optimisticActiveId, optimisticActiveByFamily, handlers } = props;
	const busy = (acc: ManagedAccount, action: string): boolean => loadingAction === `${action}:${acc.id}`;
	const activeIds = resolveFamilyActiveIds(pool, optimisticActiveByFamily, optimisticActiveId);
	const pinnedIds = resolveFamilyPinnedIds(pool, optimisticActiveByFamily, optimisticActiveId);
	const now = Date.now();
	return accounts.map((acc, accIndex) => {
		const authState = accountAuthState(acc), isAuthRequired = authState !== 'healthy';
		const isSyncing = loadingAction === `refresh:${acc.id}` || (loadingAction === 'refresh:all' && acc.enabled) || quotaRefreshing.includes(acc.id);
		const { isWarming, isWarmupQueued, accWarmup, unactivated, inLastRun } = resolveCardWarmupState(warmupState, loadingAction, acc.id);
		const frameFams = QUOTA_FAMILIES.filter((f) => (f === 'google' || f === 'argon') && (f !== 'argon' || (!argonSharesGoogleGroup(acc) && acc.quotas.argon !== undefined)) && acc.enabled && !isAuthRequired && !isFamilyCooling(acc, f, now) && activeIds[f] === acc.id);
		const hasPinned = frameFams.some((f) => pinnedIds[f] === acc.id), hasPredicted = !hasPinned && frameFams.length > 0;
		const dotTone: keyof typeof DOT_STYLES = !acc.enabled ? 'muted' : (authState === 'review' || isAccountFullyCooling(acc, now)) ? 'warn' : isAuthRequired ? 'err' : 'ok';
		const displayAlias = aliasOf(t as unknown as AliasTranslator, acc, accIndex);
		const models = accountModels?.[acc.id];
		const hasClaude = accountHasFamilyAccess(acc, 'anthropic', models, now), hasOpenAi = accountHasFamilyAccess(acc, 'openai', models, now);
		const hasArgon = accountHasArgon(acc, undefined, models !== undefined ? { source: 'discovered', models } : undefined);
		const childModels = buildAccountModelRows(acc, models);
		const canExpand = hasClaude || hasOpenAi || childModels.length > 0, isExpanded = expandedModels[acc.id] ?? false;
		const collapsedCooling = (['anthropic', 'openai'] as const).filter((f) => (f === 'anthropic' ? hasClaude : hasOpenAi) && isFamilyCooling(acc, f, now)).map((f) => (f === 'anthropic' ? 'Claude' : 'GPT-OSS'));
		const bar = (label: string, fam: QuotaFamily) => {
			const cooling = isFamilyCooling(acc, fam, now);
			const isFamActive = Boolean(acc.enabled && !isAuthRequired && !cooling && activeIds[fam] === acc.id);
			const isFamPinned = Boolean(isFamActive && pinnedIds[fam] === acc.id);
			return renderFamilyQuotaBar(t, label, fam, acc, isSyncing, {
				isActive: isFamActive, predicted: Boolean(isFamActive && !isFamPinned), canSetActive: Boolean(acc.enabled && !isAuthRequired && !cooling && !isFamPinned),
				settingActive: loadingAction === `active:${acc.id}:${fam}`, clearingCooldown: loadingAction === `clearCooldown:${acc.id}:${fam}`,
				unactivated5h: unactivated.has(`${fam}:5h`), unactivatedWeekly: unactivated.has(`${fam}:weekly`),
				onSetActive: () => void handlers.setActiveAccount(acc.id, fam), onClearCooldown: () => void handlers.clearCooldown(acc.id, fam),
			});
		};
		return h('div', { key: acc.id, className: 'agy-card-hover', style: !acc.enabled ? CARD_DISABLED : hasPinned ? CARD_PINNED : hasPredicted ? CARD_PREDICTED : CARD_BASE },
			renderCardHeader(t, acc, {
				isPrimary: acc.id === pool?.primaryAccountId, isAuthRequired, authState, dotTone,
				isEditingProxy: editingProxyId === acc.id, isEditingAlias: editingAliasId === acc.id,
				isSyncing, isWarming, isWarmupQueued, displayAlias, accountModelIds: models?.map((m) => m.id),
				accIndex, accounts, pool, loadingAction, accountActionBusy: busy, handlers, setEditingProxyId, setEditingAliasId,
			}),
			h('div', { key: 'agy-body', style: S.quotaBox },
				renderQuotaUnavailableNote(t, acc),
				renderCardWarmupNote(t, accWarmup, inLastRun),
				bar('Gemini', 'google'),
				(!argonSharesGoogleGroup(acc) && hasArgon) ? bar('Argon', 'argon') : null,
				canExpand ? h(Button, { variant: 'dashed', style: isExpanded ? EXPAND_OPEN : EXPAND_CLOSED, onClick: () => toggleExpand(acc.id) },
					uiIcon(isExpanded ? 'chevronUp' : 'chevronDown', 10),
					h('span', null, t((hasClaude || hasOpenAi) ? (isExpanded ? 'account.collapseOthers' : 'account.expandOthers') : (isExpanded ? 'account.collapseModels' : 'account.expandModels'))),
					!isExpanded && collapsedCooling.length > 0 ? h('span', { style: COOL_HINT_STYLE }, t('account.collapsedCoolingHint', { families: collapsedCooling.join(', ') })) : null) : null,
				canExpand && isExpanded ? h('div', { key: 'expanded-details' },
					hasClaude ? bar('Claude', 'anthropic') : null,
					hasOpenAi ? bar('GPT-OSS', 'openai') : null,
					childModels.length > 0 ? renderChildModels(t, childModels) : null) : null),
			editingAliasId === acc.id ? renderAliasEditor(t, acc, aliasInputs, setAliasInputs, setEditingAliasId, displayAlias, busy, handlers) : null,
			editingProxyId === acc.id ? renderProxyEditor(t, acc, pool, proxyInputs, setProxyInputs, setEditingProxyId, busy, handlers) : null);
	});
}
