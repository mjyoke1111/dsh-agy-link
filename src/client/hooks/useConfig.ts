import { postConfig, postPool } from '../api.ts';
import { useRef } from '../react.ts';
import type { StatusPayload } from '../status.ts';
import type { ShowToast } from '../ui/Toast.ts';
import type { Translator } from './useTranslation.ts';

export interface ConfigDeps {
	status: StatusPayload | null;
	refresh: () => Promise<void>;
	showToast: ShowToast;
	setLoadingAction: (value: string | null) => void;
	t: Translator;
}
export interface ConfigActions {
	setCfg: (key: string, value: unknown) => Promise<void>;
	toggleModelHidden: (id: string, hide: boolean) => Promise<void>;
	setSelectedModels: (ids: ReadonlyArray<string>) => Promise<void>;
	setMode: (mode: string) => Promise<void>;
}

export function useConfig({ status, refresh, showToast, setLoadingAction, t }: ConfigDeps): ConfigActions {
	const hiddenPendingRef = useRef<Set<string> | null>(null);
	const selectedPendingRef = useRef<ReadonlyArray<string> | null>(null);

	const write = async (busyKey: string, req: () => Promise<any>): Promise<void> => {
		setLoadingAction(busyKey);
		const res = await req();
		if (res === null || res?.ok === false) { setLoadingAction(null); showToast(t('api.genericError'), 'error'); return; }
		await refresh();
		setLoadingAction(null);
	};

	const setCfg = (key: string, value: unknown) => write(`config:${key}`, () => postConfig(key, value));
	const setMode = (mode: string) => write(`mode:${mode}`, () => postPool('mode', { mode }));

	const toggleModelHidden = async (id: string, hide: boolean): Promise<void> => {
		const next = new Set(hiddenPendingRef.current ?? status?.hiddenModels ?? []);
		if (hide) next.add(id); else next.delete(id);
		hiddenPendingRef.current = next;
		try { await setCfg('hiddenModels', Array.from(next)); }
		finally { if (hiddenPendingRef.current === next) hiddenPendingRef.current = null; }
	};

	const setSelectedModels = async (ids: ReadonlyArray<string>): Promise<void> => {
		const next = [...ids];
		selectedPendingRef.current = next;
		try { await setCfg('selectedModels', next); }
		finally { if (selectedPendingRef.current === next) selectedPendingRef.current = null; }
	};

	return { setCfg, toggleModelHidden, setSelectedModels, setMode };
}
