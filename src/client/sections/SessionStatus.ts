import type { AccountPoolData, ManagedAccount, ModelFamily } from '../../common/pool-types.ts';
import { isAccountCriticalAuth, isAccountFullyCooling, isFamilyCooling } from '../../common/quota-bench.ts';
import type { SessionQuotaWindow, SessionView } from '../../common/session-view.ts';
import { useAgyTranslation, type LocaleLike } from '../hooks/useTranslation.ts';
import { agyIcon } from '../icons.ts';
import { h, useEffect, useRef, useState } from '../react.ts';
import { useSessionView } from '../session-view.ts';
import { isUiVisible, useAgyStatus } from '../status.ts';
import { Button } from '../ui/Button.ts';
import { agyModalStore, modalHostManager, Modal, portalToBody } from '../ui/Modal.ts';
import { OrchestrationButton } from './OrchestrationButton.ts';
import { isRealSubagentItem, SubagentControl, type SubagentItem } from './SubagentPanel.ts';
import { accountDisplayAlias, type AliasTranslator } from './account-alias.ts';
import { INLINE_6 } from './helpers.ts';

export type SettingsSectionComponent = (props?: { isModal?: boolean; onClose?: () => void }) => unknown;
export type BadgeSource = 'session' | 'predicted' | 'legacy' | 'none';
export interface BadgeReadout {
	account: ManagedAccount | undefined; accountId: string | null; percent: number | null; window: SessionQuotaWindow;
	family: ModelFamily | null; model: string; source: BadgeSource; eligible: boolean; cooling: boolean; stale: boolean;
}

const FAMILY_LABEL: Record<string, string> = { google: 'Gemini', argon: 'Argon', anthropic: 'Claude', openai: 'GPT-OSS' };
const EMPTY_READOUT: BadgeReadout = { account: undefined, accountId: null, percent: null, window: 'none', family: null, model: '', source: 'none', eligible: false, cooling: false, stale: false };
const mkDot = (background: string) => ({ display: 'inline-block', width: '7px', height: '7px', borderRadius: '50%', flexShrink: 0, background } as const);
const DOT = { muted: mkDot('#64748b'), warn: mkDot('#f59e0b'), err: mkDot('#ef4444'), ok: mkDot('#10b981') } as const;
const mkPct = (color: string) => ({ color, fontWeight: 700, fontSize: '10.5px' } as const);
const PCT = { stale: mkPct('var(--agy-text-secondary)'), low: mkPct('#ef4444'), med: mkPct('#f59e0b'), high: mkPct('#10b981') } as const;
const DIALOG_HEAD = { display: 'flex', alignItems: 'center', gap: '8px' } as const;
const DIALOG_TITLE = { fontSize: '14.5px', fontWeight: 700, color: 'var(--agy-text-primary)' } as const;
const closeConsoleModal = (): void => { agyModalStore.setOpen(false); };

export function resolveBadgeReadout({ pool, accounts, view, sessionScoped, now }: {
	pool?: AccountPoolData; accounts: readonly ManagedAccount[]; view: SessionView | null; sessionScoped: boolean; now: number;
}): BadgeReadout {
	if (view !== null) {
		return {
			account: view.accountId === null ? undefined : accounts.find((a) => a.id === view.accountId),
			accountId: view.accountId, percent: view.percent, window: view.window, family: view.family,
			model: view.model, source: view.source, eligible: view.eligible, cooling: view.cooling, stale: view.stale,
		};
	}
	if (sessionScoped) return EMPTY_READOUT;
	const rawId = pool?.activeAccountId ?? pool?.lastActiveAccountId ?? pool?.activeAccountIds?.google ?? pool?.primaryAccountId;
	const account = rawId === undefined ? undefined : accounts.find((a) => a.id === rawId);
	if (account === undefined) return EMPTY_READOUT;
	const gFrac = account.quotas?.google?.remainingFraction;
	return {
		account, accountId: account.id,
		percent: typeof gFrac === 'number' && Number.isFinite(gFrac) ? Math.max(0, Math.min(100, Math.round(gFrac * 100))) : null,
		window: 'five-hour', family: 'google', model: '', source: 'legacy',
		eligible: account.enabled === true && !isAccountCriticalAuth(account), cooling: isFamilyCooling(account, 'google', now), stale: false,
	};
}

function HeaderBadge({ hostId, sessionId, t }: { hostId: string; sessionId: string; t: ReturnType<typeof useAgyTranslation> }): unknown {
	const { status } = useAgyStatus();
	const view = useSessionView(sessionId);
	const [, setTimeTick] = useState(0);
	useEffect(() => { const timer = setInterval(() => setTimeTick((n) => n + 1), 30_000); return () => clearInterval(timer); }, []);
	if (!isUiVisible(status, 'showHeaderBadge')) return null;
	const pool = status?.pool, accounts = pool?.accounts ?? [], now = Date.now();
	const subSessions = (status as unknown as { subagents?: Array<{ session: string; items: SubagentItem[] }> })?.subagents ?? [];
	const subItems = (sessionId !== '' ? subSessions.find((s) => s.session === sessionId)?.items : undefined) ?? [];
	const readout = resolveBadgeReadout({ pool, accounts, view, sessionScoped: sessionId !== '', now });
	const activeAcc = readout.account;
	const allCooling = accounts.length > 0 && accounts.every((a) => !a.enabled || isAccountCriticalAuth(a) || isAccountFullyCooling(a, now));
	const dotStyle = status === null ? DOT.muted : (status.dormantReason || allCooling || readout.cooling) ? DOT.warn : (activeAcc && isAccountCriticalAuth(activeAcc)) ? DOT.err : (status.auth?.phase === 'ok' || accounts.length > 0) ? DOT.ok : DOT.warn;
	const displayAlias = accountDisplayAlias(t as unknown as AliasTranslator, activeAcc, activeAcc ? accounts.indexOf(activeAcc) : -1);
	const activePct = readout.percent, showPct = activePct !== null && (view !== null || readout.eligible);
	const windowLabel = readout.window === 'weekly' ? t('quota.weekly') : readout.window === 'five-hour' ? t('quota.fiveHour') : '';
	const detail = activeAcc && readout.eligible
		? ` · ${t(readout.source === 'predicted' ? 'account.predictedInUse' : 'status.inUse')}: ${displayAlias}${activeAcc.email ? ` (${activeAcc.email})` : ''}${showPct ? ` · ${windowLabel} ${activePct}%` : ''}${readout.stale ? ` · ${t('header.quotaStale')}` : ''}${readout.model ? ` · ${t('header.model')}: ${readout.model}` : ''}`
		: readout.family !== null && readout.accountId === null ? ` · ${t('header.familyNoAccount', { family: FAMILY_LABEL[readout.family] ?? readout.family })}` : '';
	const pctStyle = activePct === null ? undefined : readout.stale ? PCT.stale : activePct <= 20 ? PCT.low : activePct <= 50 ? PCT.med : PCT.high;
	return h('div', { style: INLINE_6 },
		h(Button, {
			variant: 'pill', className: 'agy-btn agy-session-status-btn',
			title: status === null ? t('header.badgeLoading') : `${t('header.badgeTitle', { count: accounts.length })}${detail}`,
			onClick: () => { modalHostManager.claim(hostId); agyModalStore.setOpen(true); },
		},
			h('span', { style: dotStyle }),
			h('span', { className: 'agy-session-status-label' }, status === null ? 'AGY' : displayAlias ? `AGY · ${displayAlias}` : `AGY (${accounts.length})`),
			showPct ? h('span', { className: 'agy-session-status-label', style: pctStyle }, `${activePct}%`) : null),
		h(OrchestrationButton, { t, sessionId, liveRunning: subItems.filter((i) => i.running).length }),
		h(SubagentControl, { t, items: subItems.filter(isRealSubagentItem) }));
}

export function createSessionStatus(locale: LocaleLike, SettingsSection: SettingsSectionComponent): () => unknown {
	return function AgySessionStatus(props?: { sessionId?: string }): unknown {
		const hostIdRef = useRef<string | null>(null);
		if (hostIdRef.current === null) hostIdRef.current = 'host_' + Math.random().toString(36).slice(2);
		const hostId = hostIdRef.current;
		const [isPrimaryHost, setIsPrimaryHost] = useState<boolean>(() => {
			if (modalHostManager.activeId === null) { modalHostManager.activeId = hostId; return true; }
			return modalHostManager.activeId === hostId;
		});
		useEffect(() => modalHostManager.register(hostId, setIsPrimaryHost), [hostId]);
		const [isModalOpen, setIsModalOpen] = useState(agyModalStore.open);
		useEffect(() => agyModalStore.subscribe(() => setIsModalOpen(agyModalStore.open)), []);
		const t = useAgyTranslation(locale);
		return h('div', { style: INLINE_6 },
			h(HeaderBadge, { hostId, sessionId: props?.sessionId ?? '', t }),
			isPrimaryHost && isModalOpen ? portalToBody(h(Modal, {
				heading: h('div', { style: DIALOG_HEAD }, agyIcon(18), h('strong', { id: 'agy-console-title', style: DIALOG_TITLE }, t('console.title'))),
				closeLabel: t('console.close'), ariaLabelledby: 'agy-console-title', onClose: closeConsoleModal,
				children: h(SettingsSection, { isModal: true, onClose: closeConsoleModal }),
			})) : null);
	};
}
