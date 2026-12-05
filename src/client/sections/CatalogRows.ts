import type { Translator } from '../hooks/useTranslation.ts';
import type { StatusPayload } from '../status.ts';
import { boolRow } from './helpers.ts';

export function renderPoolWideCatalogRow(args: {
	t: Translator; status: StatusPayload; loadingAction: string | null; setCfg: (key: string, value: unknown) => Promise<void>;
}): unknown {
	return boolRow(args, 'poolWideCatalog', 'config.poolWideCatalog', 'config.poolWideCatalogDesc', args.status.poolWideCatalog === true);
}
