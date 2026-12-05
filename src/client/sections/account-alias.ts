import type { ManagedAccount } from '../../common/pool-types.ts';
import type { AgyLocaleKey } from '../locales/zh.ts';

export type AliasTranslator = (key: AgyLocaleKey, vars?: Record<string, string | number>) => string;

export function accountDisplayAlias(t: AliasTranslator, acc: ManagedAccount | undefined, index: number): string {
	if (acc === undefined) return '';
	const generated = acc.defaultAlias === true || (acc.defaultAlias === undefined && acc.systemHome === true);
	if (!generated) return acc.alias ?? '';
	if (acc.systemHome === true) return t('account.defaultAlias');
	return index < 0 ? (acc.alias ?? '') : t('account.aliasDefault', { number: index + 1 });
}
