import { effectiveFamilyCooldown, type ManagedAccount } from '../../common/pool-types.ts';
import { isFamilyCooling, isFamilyInCooldown } from '../../common/quota-bench.ts';
import { computeQuotaPacing } from '../../common/quota-pacing.ts';
import { brandIcon, FAMILY_BRAND, uiIcon } from '../icons.ts';
import type { AgyLocaleKey } from '../locales.ts';
import { h } from '../react.ts';
import { S } from '../styles.ts';
import { Button } from '../ui/Button.ts';
import { BADGE_XS, BTN_SM_20, busyContent, ELLIPSIS, fmtHM, fmtStamp, INLINE_4 } from './helpers.ts';

export interface FamilyBarActions {
	isActive?: boolean; predicted?: boolean; canSetActive?: boolean; settingActive?: boolean;
	clearingCooldown?: boolean; unactivated5h?: boolean; unactivatedWeekly?: boolean;
	onSetActive?: () => void; onClearCooldown?: () => void;
}
type QTranslator = (key: AgyLocaleKey, vars?: Record<string, string | number>) => string;
type QuotaColors = { bar: string; text: string; bg: string; border: string; pctHelp: Record<string, unknown>; pctDef: Record<string, unknown> };

const FIVE_H_MS = 5 * 3_600_000, SEVEN_D_MS = 7 * 24 * 3_600_000;
const PCT_BASE = { padding: '1px 5px', borderRadius: '4px', fontWeight: 700, fontSize: '11px', lineHeight: 1.2, minWidth: '36px', textAlign: 'center', flexShrink: 0 } as const;
const mkColors = (bar: string, text: string, bg: string, border: string): QuotaColors => ({
	bar, text, bg, border,
	pctHelp: { ...PCT_BASE, background: bg, color: text, border: `1px solid ${border}`, cursor: 'help' },
	pctDef: { ...PCT_BASE, background: bg, color: text, border: `1px solid ${border}`, cursor: 'default' },
});
const C_NONE = mkColors('var(--agy-quota-none-border)', 'var(--agy-quota-none-text)', 'var(--agy-quota-none-bg)', 'var(--agy-quota-none-border)');
const C_LOW = mkColors('linear-gradient(90deg, #dc2626, #ef4444)', 'var(--agy-quota-low-text)', 'var(--agy-quota-low-bg)', 'var(--agy-quota-low-border)');
const C_MED = mkColors('linear-gradient(90deg, #d97706, #f59e0b)', 'var(--agy-quota-med-text)', 'var(--agy-quota-med-bg)', 'var(--agy-quota-med-border)');
const C_HIGH = mkColors('linear-gradient(90deg, #059669, #10b981)', 'var(--agy-quota-high-text)', 'var(--agy-quota-high-bg)', 'var(--agy-quota-high-border)');
const getQuotaColors = (pct: number): QuotaColors => (pct < 0 ? C_NONE : pct <= 20 ? C_LOW : pct <= 50 ? C_MED : C_HIGH);

const TRACK_STYLE = { ...S.progressBarBg, position: 'relative' } as const;
const MARKER_BASE = { position: 'absolute', top: '-1px', bottom: '-1px', width: '1.5px', background: 'var(--agy-text-primary)', opacity: 0.55, pointerEvents: 'none' } as const;
const UNACT_STYLE = { ...ELLIPSIS, color: 'var(--agy-text-tertiary)', fontSize: '10px', fontWeight: 500, maxWidth: '100%' } as const;
const RESET_STYLE = { ...ELLIPSIS, color: 'var(--agy-text-secondary)', fontSize: '10.5px', fontWeight: 500, maxWidth: '100%' } as const;
const CD_BADGE = { ...BADGE_XS, background: 'rgba(245, 158, 11, 0.15)', color: '#f59e0b', borderColor: 'rgba(245, 158, 11, 0.4)' } as const;
const CD_BTN = { ...BTN_SM_20, color: 'var(--agy-warn-btn-text)', borderColor: 'var(--agy-warn-btn-border)', background: 'var(--agy-warn-btn-bg)' } as const;
const PRED_BADGE = { ...BADGE_XS, background: 'rgba(148, 163, 184, 0.14)', color: 'var(--agy-text-secondary)', borderColor: 'var(--agy-border-box)' } as const;
const ACTIVE_BADGE = { ...BADGE_XS, background: 'rgba(16, 185, 129, 0.12)', color: '#10b981', borderColor: 'rgba(16, 185, 129, 0.45)' } as const;
const FAM_BASE = { margin: '4px 0', padding: '5px 8px', background: 'var(--agy-bg-subbox)', borderRadius: '6px' } as const;
const FAM_BOX = {
	active: { ...FAM_BASE, border: '1px solid var(--dsw-alias-state-business-primary, #3b82f6)' },
	cooling: { ...FAM_BASE, border: '1px solid rgba(245, 158, 11, 0.45)' },
	normal: { ...FAM_BASE, border: '1px solid var(--agy-border-box)' },
} as const;
const FAM_HEAD = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px', minWidth: 0, fontWeight: 700, fontSize: '12px', marginBottom: '3px', color: 'var(--agy-text-primary)' } as const;
const BRAND_ROW = { display: 'flex', alignItems: 'center', gap: '5px', minWidth: 0 } as const;
const MODEL_PAUSE = { marginTop: '2px', fontSize: '10px', fontWeight: 600, color: '#f59e0b', wordBreak: 'break-word' } as const;
const UNAVAIL_BASE = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '5px', margin: '2px 0 5px 0', padding: '3px 7px', borderRadius: '6px', fontSize: '11px', fontWeight: 600 } as const;
const UNAVAIL_LOW = { ...UNAVAIL_BASE, color: C_LOW.text, background: C_LOW.bg, border: `1px solid ${C_LOW.border}` } as const;
const UNAVAIL_MED = { ...UNAVAIL_BASE, color: C_MED.text, background: C_MED.bg, border: `1px solid ${C_MED.border}` } as const;
const LINK_LOW = { color: C_LOW.text, textDecoration: 'underline', fontWeight: 700 } as const;
const LINK_MED = { color: C_MED.text, textDecoration: 'underline', fontWeight: 700 } as const;
const STALE_STAMP = { fontWeight: 500, opacity: 0.85 } as const;

export function formatQuotaWindow(t: (key: AgyLocaleKey) => string, resetTimeStr?: string): { resetText: string; expired: boolean } {
	if (!resetTimeStr) return { resetText: '', expired: false };
	try {
		const d = new Date(resetTimeStr), diffMs = d.getTime() - Date.now();
		if (Number.isNaN(d.getTime()) || diffMs <= 0) return { resetText: '', expired: true };
		const totalMins = Math.ceil(diffMs / 60000), days = Math.floor(totalMins / 1440), hours = Math.floor((totalMins % 1440) / 60), mins = totalMins % 60;
		const cd = days > 0 ? `${days}${t('duration.day')} ${hours}${t('duration.hour')}` : hours > 0 ? `${hours}${t('duration.hour')} ${mins}${t('duration.minute')}` : `${mins}${t('duration.minute')}`;
		const hm = fmtHM(d);
		return { resetText: days >= 1 ? `${d.getMonth() + 1}/${d.getDate()} ${hm} (${cd})` : `${hm} (${cd})`, expired: false };
	} catch { return { resetText: '', expired: true }; }
}

function describePacing(t: QTranslator, windowMs: number, resetStr: string, rawFraction?: number, rawReset?: string, unactivated = false) {
	const pacing = typeof rawFraction === 'number' ? computeQuotaPacing(rawFraction, rawReset, windowMs, Date.now(), unactivated ? { unactivated: true } : undefined) : null;
	const paceLabel = !pacing ? ''
		: pacing.status === 'surplus' ? t('quota.paceSurplus', { pct: Math.round(Math.abs(pacing.surplus) * 100) })
		: pacing.status === 'burning_fast' ? t('quota.paceFast', { pct: Math.round(Math.abs(pacing.surplus) * 100) })
		: pacing.status === 'on_track' ? t('quota.paceOnTrack')
		: pacing.status === 'unactivated' ? t('quota.unactivated') : '';
	const tooltipText = typeof rawFraction === 'number'
		? `${(rawFraction * 100).toFixed(1)}%${paceLabel ? ` · ${paceLabel}` : ''}${rawReset ? ` · reset: ${rawReset}` : ''}`
		: (resetStr ? `↻ ${resetStr}` : undefined);
	const fullStart = typeof rawFraction === 'number' && rawFraction >= 0.999 && pacing !== null && pacing.elapsedFraction < 0.04;
	const showTimeMarker = pacing !== null && !fullStart && (pacing.status === 'surplus' || pacing.status === 'on_track' || pacing.status === 'burning_fast');
	return { pacing, tooltipText, showTimeMarker, markerLeftPct: showTimeMarker ? Math.max(2, Math.min(98, Math.round(pacing.timeRemainingFraction * 100))) : 0 };
}

const renderLine = (
	t: QTranslator, windowName: string, percent: number, c: QuotaColors, resetStr: string,
	windowMs: number, rawFraction?: number, rawReset?: string, isRefreshing = false, unactivated = false,
): unknown => {
	const isShimmer = isRefreshing;
	const { pacing, tooltipText, showTimeMarker, markerLeftPct } = describePacing(t, windowMs, resetStr, rawFraction, rawReset, unactivated);
	return h('div', { className: 'agy-quota-line', style: LINE_ROW },
		h('span', { title: windowName, style: WIN_LBL }, windowName),
		h('div', { className: isShimmer ? 'agy-shimmer-track' : '', style: TRACK_STYLE, title: tooltipText },
			h('div', { className: 'agy-progress-fill', style: { width: `${percent < 0 ? 100 : percent}%`, height: '100%', background: c.bar, borderRadius: '3px' } }),
			showTimeMarker ? h('span', { title: t('quota.timeMarkerTitle'), style: { ...MARKER_BASE, left: `${markerLeftPct}%` } }) : null),
		h('span', { title: tooltipText, style: tooltipText ? c.pctHelp : c.pctDef }, percent < 0 ? '—' : `${percent}%`),
		h('div', { style: RST_COL },
			pacing?.status === 'unactivated' ? h('span', { title: t('quota.unactivated'), style: UNACT_STYLE }, t('quota.unactivated'))
				: resetStr ? h('span', { title: resetStr, style: RESET_STYLE }, `↻ ${resetStr}`) : null));
};
const LINE_ROW = { display: 'flex', alignItems: 'center', fontSize: '11.5px', margin: '2px 0', minWidth: 0 } as const;
const WIN_LBL = { ...ELLIPSIS, width: '64px', color: 'var(--agy-text-window-label)', fontSize: '11px', fontWeight: 600, flexShrink: 0 } as const;
const RST_COL = { display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end', width: '150px', minWidth: '150px', flexShrink: 0, marginLeft: '6px', overflow: 'hidden' } as const;

const setActiveBtn = (t: (key: AgyLocaleKey) => string, actions: FamilyBarActions): unknown =>
	h(Button, { key: 'fam-set-active', variant: 'default', size: 'sm', className: 'agy-btn', style: BTN_SM_20, title: t('account.setActive'), disabled: actions.settingActive, onClick: actions.onSetActive },
		...busyContent(Boolean(actions.settingActive), t('account.settingActive'), uiIcon('zap', 10), t('account.setActive')));

function renderFamilyHeaderActions(t: QTranslator, cooling: boolean, cooldownTip: string, actions?: FamilyBarActions): unknown {
	if (cooling) {
		return h('div', { style: INLINE_4 },
			h('span', { key: 'cd-badge', title: cooldownTip, style: CD_BADGE }, uiIcon('alert', 10, '#f59e0b'), t('status.cooldown')),
			actions?.onClearCooldown ? h(Button, { key: 'clear-cd', variant: 'default', size: 'sm', className: 'agy-btn', style: CD_BTN, disabled: actions.clearingCooldown, onClick: actions.onClearCooldown },
				...busyContent(Boolean(actions.clearingCooldown), t('account.clearCooldown'), uiIcon('zap', 10, 'var(--agy-warn-btn-text)'), t('account.clearCooldown'))) : null);
	}
	if (actions?.isActive) {
		const predicted = actions.predicted === true;
		const label = predicted ? t('account.predictedInUse') : t('status.inUse');
		const badge = h('span', { key: 'fam-active', title: label, style: predicted ? PRED_BADGE : ACTIVE_BADGE }, uiIcon('zap', 10, predicted ? 'var(--agy-text-secondary)' : '#10b981'), label);
		return predicted ? h('div', { key: 'fam-predicted', style: INLINE_4 }, badge, actions.canSetActive && actions.onSetActive ? setActiveBtn(t, actions) : null) : badge;
	}
	return actions?.canSetActive && actions.onSetActive ? setActiveBtn(t, actions) : null;
}

const staleResetNote = (t: QTranslator, expired: boolean, hasValue: boolean, percent: number, updatedAt?: number): string =>
	!expired || !hasValue ? '' : percent >= 100 ? t('quota.windowReset') : (typeof updatedAt === 'number' && updatedAt > 0 ? t('quota.windowResetStale', { time: fmtStamp(updatedAt) }) : '');

export function renderFamilyQuotaBar(
	t: QTranslator, label: string, familyKey: 'google' | 'argon' | 'anthropic' | 'openai',
	acc: ManagedAccount, isRefreshing = false, familyActions?: FamilyBarActions,
): unknown {
	const info = acc.quotas[familyKey], now = Date.now(), cooling = isFamilyCooling(acc, familyKey, now);
	const cd = isFamilyInCooldown(acc, familyKey, now) ? effectiveFamilyCooldown(acc, familyKey) : undefined;
	const cooldownTip = cd && cd.cooldownUntil > now ? (() => {
		const mins = Math.max(1, Math.ceil((cd.cooldownUntil - now) / 60_000)), hrs = Math.floor(mins / 60);
		return `${cd.reason} · ${hrs > 0 ? `${hrs}${t('duration.hour')} ${mins % 60}${t('duration.minute')}` : `${mins}${t('duration.minute')}`}`;
	})() : t('status.cooldown');
	const has5h = typeof info?.remainingFraction === 'number' && Number.isFinite(info.remainingFraction);
	const pct5h = has5h ? Math.max(0, Math.min(100, Math.round(info!.remainingFraction! * 100))) : -1;
	const w5h = formatQuotaWindow(t, info?.resetTime);
	const hasWeekly = typeof info?.weeklyFraction === 'number' && Number.isFinite(info.weeklyFraction);
	const pctWeekly = hasWeekly ? Math.max(0, Math.min(100, Math.round(info!.weeklyFraction! * 100))) : -1;
	const wWeekly = formatQuotaWindow(t, info?.weeklyResetTime);
	const paused = Object.entries(acc.modelCooldowns ?? {}).filter(([, c]) => c.cooldownUntil > now).sort(([a], [b]) => a.localeCompare(b));
	return h('div', { 'data-family': familyKey, style: !cooling && familyActions?.isActive ? FAM_BOX.active : cooling ? FAM_BOX.cooling : FAM_BOX.normal },
		h('div', { style: FAM_HEAD },
			h('div', { style: BRAND_ROW }, brandIcon(FAMILY_BRAND[familyKey], 13), h('span', null, label)),
			renderFamilyHeaderActions(t, cooling, cooldownTip, familyActions)),
		(has5h || (!hasWeekly && familyKey !== 'argon'))
			? renderLine(t, t('quota.fiveHour'), pct5h, getQuotaColors(pct5h), w5h.resetText || staleResetNote(t, w5h.expired, has5h, pct5h, info?.updatedAt), FIVE_H_MS, info?.remainingFraction, info?.resetTime, isRefreshing, Boolean(familyActions?.unactivated5h)) : null,
		renderLine(t, t('quota.weekly'), pctWeekly, getQuotaColors(pctWeekly), wWeekly.resetText || staleResetNote(t, wWeekly.expired, hasWeekly, pctWeekly, info?.updatedAt), SEVEN_D_MS, info?.weeklyFraction, info?.weeklyResetTime, isRefreshing, Boolean(familyActions?.unactivatedWeekly)),
		paused.length > 0 ? h('div', { style: MODEL_PAUSE }, `${t('quota.modelPaused')}: ${paused.map(([m, c]) => `${m} → ${new Date(c.cooldownUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`).join(' · ')}`) : null);
}

export function renderQuotaUnavailableNote(t: QTranslator, acc: ManagedAccount): unknown {
	const state = acc.quotaUnavailable;
	if (!state) return null;
	const stamps = Object.values(acc.quotas).map((q) => q?.updatedAt ?? 0).filter((ts) => ts > 0);
	const oldest = stamps.length > 0 ? Math.min(...stamps) : 0;
	const has5hEvidence = Object.values(acc.quotas).some((q) => typeof q?.remainingFraction === 'number' && (q?.updatedAt ?? 0) > state.since);
	const reasonKey = state.reason === 'no_summary_access' && has5hEvidence ? 'quota.unavailable.no_summary_access_paid' : `quota.unavailable.${state.reason}`;
	const critical = state.reason === 'validation_required' || state.reason === 'tos_violation';
	const actionUrl = typeof state.actionUrl === 'string' && state.actionUrl.startsWith('https://') ? state.actionUrl : undefined;
	return h('div', { key: 'agy-quota-unavailable', style: critical ? UNAVAIL_LOW : UNAVAIL_MED },
		uiIcon('alert', 10, critical ? C_LOW.text : C_MED.text),
		h('span', null, `${t('quota.unavailableTitle')} · ${t(reasonKey as AgyLocaleKey)}`),
		actionUrl ? h('a', { href: actionUrl, target: '_blank', rel: 'noopener noreferrer', style: critical ? LINK_LOW : LINK_MED }, t('quota.verifyNow')) : null,
		oldest > 0 ? h('span', { style: STALE_STAMP }, t('quota.unavailableSince', { time: fmtStamp(oldest) })) : null);
}
