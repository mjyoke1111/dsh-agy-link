import type { ManagedAccount } from '../../common/pool-types.ts';
import type { QuotaFamily } from '../../common/quota-bench.ts';
import { postPool } from '../api.ts';
import type { StatusPayload } from '../status.ts';
import type { ShowToast } from '../ui/Toast.ts';
import type { Translator } from './useTranslation.ts';
import { accountDisplayAlias, type AliasTranslator } from '../sections/account-alias.ts';

export interface AccountsDeps {
	status: StatusPayload | null;
	refresh: () => Promise<void>;
	showToast: ShowToast;
	setLoadingAction: (value: string | null) => void;
	t: Translator;
	proxyInputs: Record<string, string>;
	setEditingProxyId: (id: string | null) => void;
	aliasInputs: Record<string, string>;
	setEditingAliasId: (id: string | null) => void;
	setOptimisticActiveByFamily: (updater: (prev: Partial<Record<QuotaFamily, string>>) => Partial<Record<QuotaFamily, string>>) => void;
}
export interface AccountActions {
	reorderAccounts: (newIds: string[]) => Promise<void>;
	moveAccount: (accId: string, delta: number) => Promise<void>;
	setActiveAccount: (id: string, family?: QuotaFamily) => Promise<void>;
	removeAccount: (id: string, alias: string) => Promise<void>;
	toggleAccountEnabled: (acc: ManagedAccount) => Promise<void>;
	refreshQuota: (id?: string) => Promise<void>;
	warmupAccount: (id?: string) => Promise<void>;
	saveProxy: (id: string) => Promise<void>;
	saveAlias: (id: string) => Promise<void>;
	clearCooldown: (id?: string, family?: QuotaFamily) => Promise<void>;
}

type RunPool = (busy: string, op: string, body: Record<string, unknown>, onOk: (res: any) => Promise<void> | void) => Promise<void>;

function createRunner(deps: AccountsDeps): { run: RunPool; fail: () => void } {
	const { refresh, showToast, setLoadingAction, t } = deps;
	const fail = () => showToast(t('api.genericError'), 'error');
	const run: RunPool = async (busy, op, body, onOk) => {
		setLoadingAction(busy);
		try {
			const res = await postPool(op, body);
			if (res === null || res?.ok === false) { fail(); return; }
			await refresh();
			await onOk(res);
		} finally { setLoadingAction(null); }
	};
	return { run, fail };
}

export function useAccounts(deps: AccountsDeps): AccountActions {
	const { status, refresh, showToast, setLoadingAction, t, proxyInputs, setEditingProxyId, aliasInputs, setEditingAliasId, setOptimisticActiveByFamily } = deps;
	const { run, fail } = createRunner(deps);

	const reorderAccounts = (ids: string[]) => run('pool:reorder', 'reorder', { ids }, () => showToast(t('account.reordered'), 'success'));
	const moveAccount = async (accId: string, delta: number): Promise<void> => {
		const ids = (status?.pool?.accounts ?? []).map((a) => a.id);
		const idx = ids.indexOf(accId), next = idx + delta;
		if (idx === -1 || next < 0 || next >= ids.length) return;
		const [moved] = ids.splice(idx, 1);
		if (moved) ids.splice(next, 0, moved);
		await reorderAccounts(ids);
	};

	const saveAlias = async (id: string): Promise<void> => {
		const alias = (aliasInputs[id] ?? '').trim();
		if (alias === '') { showToast(t('account.renameEmpty'), 'error'); return; }
		setLoadingAction(`alias:${id}`);
		try {
			const res = await postPool('alias', { id, alias });
			if (res === null || res?.ok === false) { fail(); return; }
			await refresh(); setEditingAliasId(null); showToast(t('account.renamed'), 'success');
		} finally { setLoadingAction(null); }
	};

	const setActiveAccount = async (id: string, family: QuotaFamily = 'google'): Promise<void> => {
		setOptimisticActiveByFamily((prev) => ({ ...prev, [family]: id }));
		setLoadingAction(`active:${id}:${family}`);
		const clearOpt = () => setOptimisticActiveByFamily((prev) => {
			if (prev[family] !== id) return prev;
			const next = { ...prev }; delete next[family]; return next;
		});
		try {
			const res = await postPool('set-active', { id, family });
			if (res?.ok) { await refresh(); showToast(t('account.activeSet'), 'success'); }
			else { clearOpt(); showToast(res?.error || t('account.activeSetFailed'), 'error'); }
		} catch { clearOpt(); showToast(t('account.activeSetFailed'), 'error'); }
		finally { clearOpt(); setLoadingAction(null); }
	};

	const removeAccount = (id: string, alias: string) =>
		run(`remove:${id}`, 'remove', { id }, () => showToast(t('account.removed', { alias }), 'info'));

	const toggleAccountEnabled = (acc: ManagedAccount) => {
		const enabled = !acc.enabled;
		return run(`enable:${acc.id}`, 'enable', { id: acc.id, enabled }, () => {
			const accounts = status?.pool?.accounts ?? [];
			const alias = accountDisplayAlias(t as unknown as AliasTranslator, acc, accounts.indexOf(acc));
			showToast(t(enabled ? 'account.enabledToast' : 'account.disabledToast', { alias }), 'success');
		});
	};

	const refreshQuota = (id?: string) => run(id ? `refresh:${id}` : 'refresh:all', 'refresh-quota', { id }, (res) => {
		if (res?.alreadyRunning === true) { showToast(t('quota.refreshInProgress'), 'info'); return; }
		showToast(res?.pending === true ? t('quota.refreshStarted') : t('quota.refreshed'), res?.pending === true ? 'info' : 'success');
	});

	const warmupAccount = (id?: string) => run(id ? `warmup:${id}` : 'warmup:all', 'warmup', { ...(id ? { id } : { all: true }), force: false, ignoreFailureBackoff: true }, (res) => {
		if (res?.alreadyRunning === true) { showToast(t('warmup.alreadyRunning'), 'info'); return; }
		if (res?.pending === true) { showToast(t('warmup.started'), 'info'); return; }
		const list: any[] = Array.isArray(res.results) ? res.results : [];
		const skipped = list.filter((r) => r.skipped).length;
		const ok = list.filter((r) => r.success && !r.skipped).length;
		if (ok > 0) showToast(id ? t('warmup.success') : t('warmup.allSuccess'), 'success');
		else if (skipped > 0 && list.length === skipped) showToast(t('warmup.skipped'), 'info');
		else fail();
	});

	const saveProxy = (id: string) => run(`proxy:${id}`, 'proxy', { id, proxyUrl: proxyInputs[id] }, () => {
		setEditingProxyId(null); showToast(t('proxy.saved'), 'success');
	});

	const clearCooldown = (id?: string, family?: QuotaFamily) => run(
		`clearCooldown:${id ?? 'all'}:${family ?? 'all'}`, 'clear-cooldown',
		{ ...(id ? { id } : {}), ...(family ? { family } : {}) },
		() => showToast(t('account.clearCooldownDone'), 'success'),
	);

	return { reorderAccounts, moveAccount, setActiveAccount, removeAccount, toggleAccountEnabled, refreshQuota, warmupAccount, saveProxy, saveAlias, clearCooldown };
}
