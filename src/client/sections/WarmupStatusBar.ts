import type { ManagedAccount } from '../../common/pool-types.ts';
import type { WarmupStatusSnapshot } from '../../common/warmup-types.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { h } from '../react.ts';
import { S } from '../styles.ts';
import { Spinner } from '../ui/Spinner.ts';
import { accountDisplayAlias } from './account-alias.ts';
import { ELLIPSIS, fmtHM } from './helpers.ts';

const RUNNING_STYLE = { ...S.badgeTag!, ...ELLIPSIS, fontSize: '11px', padding: '2px 7px', gap: '5px', maxWidth: '100%', color: '#f97316', borderColor: 'rgba(249, 115, 22, 0.35)', background: 'rgba(249, 115, 22, 0.08)' } as const;
const LAST_BASE = { ...ELLIPSIS, fontSize: '11px', fontWeight: 500, maxWidth: '100%' } as const;
const LAST_STYLES = {
	warnHelp: { ...LAST_BASE, color: 'var(--agy-warn-text)', cursor: 'help' },
	warnDef: { ...LAST_BASE, color: 'var(--agy-warn-text)', cursor: 'default' },
	okHelp: { ...LAST_BASE, color: 'var(--agy-text-tertiary)', cursor: 'help' },
	okDef: { ...LAST_BASE, color: 'var(--agy-text-tertiary)', cursor: 'default' },
} as const;

export function WarmupStatusBar({ t, warmupState, accounts }: { t: Translator; warmupState: WarmupStatusSnapshot | null | undefined; accounts: readonly ManagedAccount[] }): unknown {
	if (!warmupState) return null;
	if (warmupState.running) {
		const idx = warmupState.currentAccountId ? accounts.findIndex((a) => a.id === warmupState.currentAccountId) : -1;
		const accountLabel = idx >= 0 ? accountDisplayAlias(t as never, accounts[idx], idx) : (warmupState.currentAccountId || '');
		const label = accountLabel ? t('warmup.progressCurrent', { completed: warmupState.completed, total: warmupState.total, account: accountLabel }) : t('warmup.progress', { completed: warmupState.completed, total: warmupState.total });
		return h('span', { key: 'warmup-running-badge', title: label, style: RUNNING_STYLE }, Spinner(), label);
	}
	const last = warmupState.lastRun;
	if (!last) return null;
	const detail = last.accounts.map((a) => `${a.alias}: ok=${a.succeeded}, skip=${a.skipped}, fail=${a.failed}${a.lastError ? ` (${a.lastError.slice(0, 120)})` : (a.probed === 0 && a.skipReason ? ` (${a.skipReason.slice(0, 120)})` : '')}`).join('\n');
	return h('span', {
		key: 'warmup-last-run', title: detail || undefined,
		style: last.failed > 0 ? (detail ? LAST_STYLES.warnHelp : LAST_STYLES.warnDef) : (detail ? LAST_STYLES.okHelp : LAST_STYLES.okDef),
	}, t('warmup.lastRun', { time: fmtHM(new Date(last.finishedAt)), ok: last.succeeded, skipped: last.skipped, failed: last.failed }));
}
