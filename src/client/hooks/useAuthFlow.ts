import type { ManagedAccount } from '../../common/pool-types.ts';
import { en, type AgyLocaleKey } from '../locales.ts';
import { postPool } from '../api.ts';
import { useEffect, useRef, useState } from '../react.ts';
import type { StatusPayload } from '../status.ts';
import type { ShowToast } from '../ui/Toast.ts';
import type { Translator } from './useTranslation.ts';

export interface AuthFlowDeps {
	status: StatusPayload | null;
	refresh: () => Promise<void>;
	showToast: ShowToast;
	setLoadingAction: (value: string | null) => void;
	t: Translator;
}
export interface AuthFlow {
	addingAccount: boolean; setAddingAccount: (value: boolean) => void;
	importMode: boolean; setImportMode: (value: boolean) => void;
	reauthAccountId: string | null;
	aliasInput: string; setAliasInput: (value: string) => void;
	addProxyInput: string; setAddProxyInput: (value: string) => void;
	authCodeInput: string; setAuthCodeInput: (value: string) => void;
	tokenInput: string; setTokenInput: (value: string) => void;
	safeMessage: (code?: string) => string;
	handleBeginAddAccount: () => Promise<void>;
	handleBeginReauth: (acc: ManagedAccount) => Promise<void>;
	handleCompleteAddAccount: () => Promise<void>;
	handleCancelAddAccount: () => Promise<void>;
	handleImportToken: () => Promise<void>;
	poolAuth: StatusPayload['poolAuth'] | undefined;
	flowPhase: 'idle' | 'waiting' | 'exchanging' | 'done' | 'failed';
	flowActive: boolean;
}

const toSafeMessage = (t: Translator, code?: string): string => {
	const key = `auth.code.${code ?? ''}` as AgyLocaleKey;
	return code && key in en ? t(key) : t('api.genericError');
};

export function useAuthFlow({ status, refresh, showToast, setLoadingAction, t }: AuthFlowDeps): AuthFlow {
	const [aliasInput, setAliasInput] = useState('');
	const [addingAccount, setAddingAccount] = useState(false);
	const [importMode, setImportMode] = useState(false);
	const [reauthAccountId, setReauthAccountId] = useState<string | null>(null);
	const [authCodeInput, setAuthCodeInput] = useState('');
	const [addProxyInput, setAddProxyInput] = useState('');
	const [tokenInput, setTokenInput] = useState('');
	const flowStartedRef = useRef(false);

	const safeMessage = (code?: string) => toSafeMessage(t, code);
	const resetForm = () => {
		setAuthCodeInput(''); setAliasInput(''); setAddProxyInput('');
		setTokenInput(''); setImportMode(false); setReauthAccountId(null);
	};

	const beginReq = async (payload: Record<string, unknown>, busyKey: string) => {
		setLoadingAction(busyKey);
		const res = await postPool('begin-add', payload);
		setLoadingAction(null);
		if (res?.ok) {
			flowStartedRef.current = true;
			await refresh();
			showToast(res.browserOpened ? t('auth.browserOpened') : t('auth.browserManual'), res.browserOpened ? 'info' : 'warn');
		} else showToast(res?.code ? safeMessage(res.code) : t('auth.startFailed'), 'error');
	};

	useEffect(() => {
		if (!addingAccount || !flowStartedRef.current) return;
		const pa = status?.poolAuth;
		if (!pa) return;
		if (pa.phase === 'done') {
			flowStartedRef.current = false; setAddingAccount(false); resetForm();
			showToast(safeMessage(pa.code), 'success');
		} else if (pa.phase === 'failed') {
			flowStartedRef.current = false; showToast(safeMessage(pa.code), 'error');
		}
	}, [addingAccount, status?.poolAuth?.phase, status?.poolAuth?.code]);

	const handleBeginAddAccount = () => {
		const alias = aliasInput.trim(), proxyUrl = addProxyInput.trim();
		return beginReq({ ...(reauthAccountId ? { accountId: reauthAccountId } : {}), ...(alias ? { alias } : {}), ...(proxyUrl ? { proxyUrl } : {}) }, 'pool:beginAdd');
	};

	const handleBeginReauth = (acc: ManagedAccount) => {
		setAddingAccount(true); setImportMode(false); setReauthAccountId(acc.id);
		setAliasInput(acc.alias); setAddProxyInput(acc.proxyUrl ?? ''); setAuthCodeInput('');
		return beginReq({ accountId: acc.id, ...(acc.proxyUrl ? { proxyUrl: acc.proxyUrl } : {}) }, `reauth:${acc.id}`);
	};

	const handleCompleteAddAccount = async () => {
		const code = authCodeInput.trim();
		if (!code) return;
		setLoadingAction('pool:completeAdd');
		const res = await postPool('complete-add', { code });
		setLoadingAction(null);
		if (res?.ok) {
			flowStartedRef.current = false; resetForm(); setAddingAccount(false); await refresh();
			showToast(safeMessage(res.code), 'success');
		} else showToast(safeMessage(res?.code), 'error');
	};

	const handleCancelAddAccount = async () => {
		flowStartedRef.current = false;
		await postPool('cancel-add', {});
		resetForm(); setAddingAccount(false); await refresh();
	};

	const handleImportToken = async () => {
		const token = tokenInput.trim();
		if (!token) return;
		setLoadingAction('pool:importToken');
		const alias = aliasInput.trim(), proxyUrl = addProxyInput.trim();
		const res = await postPool('import', { token, ...(alias ? { alias } : {}), ...(proxyUrl ? { proxyUrl } : {}) });
		setLoadingAction(null);
		if (res?.ok) {
			resetForm(); setAddingAccount(false); await refresh();
			showToast(`${t('auth.importSuccess')}${res.email ? ` (${res.email})` : ''}`, 'success');
		} else showToast(res?.error ? `${t('auth.importFailed')}: ${res.error}` : t('auth.importFailed'), 'error');
	};

	const poolAuth = status?.poolAuth;
	const flowPhase = poolAuth?.phase ?? 'idle';
	return {
		addingAccount, setAddingAccount, importMode, setImportMode, reauthAccountId,
		aliasInput, setAliasInput, addProxyInput, setAddProxyInput, authCodeInput, setAuthCodeInput, tokenInput, setTokenInput,
		safeMessage, handleBeginAddAccount, handleBeginReauth, handleCompleteAddAccount, handleCancelAddAccount, handleImportToken,
		poolAuth, flowPhase, flowActive: flowPhase === 'waiting' || flowPhase === 'exchanging',
	};
}
