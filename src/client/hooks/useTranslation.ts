// Locale binding hook shared by the console, the modal and the header badge.
// Re-renders the mounted component whenever either the host locale revision or
// the plugin's unified Language setting changes.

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
		const unsubHost = locale.subscribe(() => rerender((revision) => revision + 1));
		const unsubOverride = subscribeLocaleOverride(() => rerender((revision) => revision + 1));
		return () => {
			unsubHost();
			unsubOverride();
		};
	}, []);
	const hostBound = locale.bind(NS) as Translator;
	if (getClientLocaleOverride() === null) return hostBound;
	return ((key: AgyLocaleKey, params?: Record<string, unknown>) =>
		translateWithOverride(key, params) ?? hostBound(key, params)) as Translator;
}
