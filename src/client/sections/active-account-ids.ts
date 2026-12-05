import type { AccountPoolData } from '../../common/pool-types.ts';
import { QUOTA_FAMILIES, type QuotaFamily } from '../../common/quota-bench.ts';

type OptByFamily = Partial<Record<QuotaFamily, string>> | undefined;
type OptId = string | null | undefined;

function resolveByFamily(pool: AccountPoolData | undefined, optFam: OptByFamily, optId: OptId, includeResolved: boolean): Partial<Record<QuotaFamily, string>> {
	const out: Partial<Record<QuotaFamily, string>> = {};
	for (const fam of QUOTA_FAMILIES) {
		const fallback = fam === 'google'
			? (includeResolved
				? (pool?.activeAccountId ?? pool?.lastActiveAccountId ?? pool?.activeAccountIds?.google ?? pool?.primaryAccountId)
				: (pool?.activeAccountId ?? pool?.activeAccountIds?.google ?? pool?.lastActiveAccountId))
			: pool?.activeAccountIds?.[fam];
		out[fam] = optFam?.[fam]
			?? (fam === 'google' ? optId ?? undefined : undefined)
			?? (includeResolved ? pool?.resolvedActiveAccountIds?.[fam] : undefined)
			?? fallback;
	}
	return out;
}

export const resolveFamilyActiveIds = (pool: AccountPoolData | undefined, optFam: OptByFamily, optId: OptId) =>
	resolveByFamily(pool, optFam, optId, true);

export const resolveFamilyPinnedIds = (pool: AccountPoolData | undefined, optFam: OptByFamily, optId: OptId) =>
	resolveByFamily(pool, optFam, optId, false);
