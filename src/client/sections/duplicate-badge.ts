import { siblingAliases } from '../../common/account-duplicates.ts';
import type { ManagedAccount } from '../../common/pool-types.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { uiIcon } from '../icons.ts';
import { h } from '../react.ts';
import { BADGE_XS } from './helpers.ts';

const DUP_STYLE = { ...BADGE_XS, background: 'var(--agy-badge-email-bg)', color: '#b45309', borderColor: '#fcd34d' } as const;

export function renderDuplicateBadge(t: Translator, acc: ManagedAccount, accounts: readonly ManagedAccount[]): unknown {
	const siblings = siblingAliases(acc, accounts);
	if (siblings.length === 0) return null;
	return h('span', { style: DUP_STYLE, title: `${t('status.duplicateTitle')}: ${siblings.join(', ')}` },
		uiIcon('alert', 10, '#b45309'), t('status.duplicate'));
}
