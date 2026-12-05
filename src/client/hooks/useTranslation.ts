import { NS, type AgyLocaleKey } from '../locales.ts';
import { getClientLocaleOverride, subscribeLocaleOverride, translateWithOverride } from '../i18n-bridge.ts';
import { useEffect, useState } from '../react.ts';

export interface LocaleLike {
	subscribe(listener: () => void): () => void;
	bind(namespace: string): (key: any, params?: Record<string, unknown>) => string;
}
export type Translator = (key: AgyLocaleKey, params?: Record<string, unknown>) => string;

export function useAgyTranslation(locale: LocaleLike): Translator {
	const [, rerender] = useState(0);
	useEffect(() => {
		const bump = () => rerender((r) => r + 1);
		const u1 = locale.subscribe(bump);
		const u2 = subscribeLocaleOverride(bump);
		return () => { u1(); u2(); };
	}, []);
	const hostBound = locale.bind(NS) as Translator;
	if (getClientLocaleOverride() === null) return hostBound;
	return ((k: AgyLocaleKey, p?: Record<string, unknown>) => translateWithOverride(k, p) ?? hostBound(k, p)) as Translator;
}
