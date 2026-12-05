import { homedir } from 'node:os'
import type { AccountPlanTier, FamilyQuotaInfo, ManagedAccount, ModelFamily } from '../common/pool-types.ts'
import type { AccountPoolManager } from './pool.ts'
import { acquireCrossProcessSlotLock, credentialFingerprint, credentialSlotMutex, parseCredentialDoc, readPrimaryCredential, writePrimaryCredential } from './credential-slot.ts'
import { readAgyUsage, usageGroupsToFamilies, type AgyUsageGroup } from './agy-usage.ts'
import { probeCliPlanTierWithGate } from './agy-acp-tier.ts'
import { createPlanTierReverify, type PlanTierReverify } from './plan-tier-reverify.ts'
import { supportsSshIsolation } from '../runtime/agy/env.ts'
import { buildAgyEnvWithProxy, pickProxy } from '../runtime/net/account-env.ts'
import { CLI_USAGE_TIMEOUT_RETRY_MS } from '../common/timeouts.ts'
import { CLI_TOKEN_SAFETY_MS, prepareCliToken as prepareCliTokenImpl } from '../features/quota/cli-token.ts'
import { sameCredentialGrant, type StoredToken } from '../domain/quota/identity.ts'
import type { DiscoveredModelsResponse, QuotaSummaryResponse, UserQuotaResponse } from '../domain/quota/parse.ts'
import { refreshAccountQuotaPipeline, type QuotaRefreshDeps } from '../features/quota/refresh.ts'
import { detectEmailFromAgyLogs, reverifyFlaggedAccounts, sweepPoolQuotas, type PoolSweepDeps } from '../features/quota/pool-sweep.ts'
import { EndpointHealth } from '../features/quota/endpoint-health.ts'
import { fetchAvailableModels as fetchAvailableModelsImpl, fetchQuotaSummary as fetchQuotaSummaryImpl, fetchUserInfo as fetchUserInfoImpl, fetchUserQuota as fetchUserQuotaImpl, requestQuotaSummaryEndpoint, requestUserQuotaEndpoint, type QuotaHttpDeps, type QuotaSummaryFailure } from '../features/quota/http.ts'
import { getStoredToken as getStoredTokenImpl, cliTokenSource, getValidAccessToken as getValidAccessTokenImpl, isCurrentAccountGrant as isCurrentAccountGrantImpl, persistRefreshedToken as persistRefreshedTokenImpl, quotaTokenFilePath, readSystemKeychainToken as readSystemKeychainTokenImpl, type QuotaTokenDeps, type RefreshedTokenInput } from '../features/quota/token.ts'

export { isStale5hBucket, mergeFallbackFamilyQuota, pickFamilyQuota, QUOTA_WINDOW_MATCH_TOLERANCE_MS, sameQuotaWindow, shouldReleaseOrphanedCooldown, summaryHasArgonGroup } from '../domain/quota/buckets.ts'
export type { QuotaGroupShape } from '../domain/quota/buckets.ts'
export { agyUserAgent, AGY_UA_MIN_VERSION, normalizeStoredToken, sameCredentialGrant, staggerJitterMs } from '../domain/quota/identity.ts'
export type { StoredToken } from '../domain/quota/identity.ts'
export { OAUTH_USERINFO_URL } from '../features/quota/http.ts'
export { readLinuxSecretToken, readMacKeychainToken, readWindowsCredentialToken } from '../features/quota/token.ts'
export type { UserQuotaBucket, UserQuotaResponse } from '../domain/quota/parse.ts'
export { detectEmailFromAgyLogs } from '../features/quota/pool-sweep.ts'

export class QuotaService {
  private preferredEndpointIndex = 0
  private readonly tokenRefreshInFlight = new Map<string, Promise<string | null>>()
  private readonly endpointHealth = new EndpointHealth()
  private readonly summaryFailures = new Map<string, QuotaSummaryFailure | null>()
  private readonly refreshingCounts = new Map<string, number>()
  private refreshAllDepth = 0
  private readonly lastCliUsageGroups = new Map<string, readonly AgyUsageGroup[]>()
  private readonly cliUsageSkipUntil = new Map<string, number>()
  private readonly acpTierSkipUntil = new Map<string, number>()
  private readonly planTierReverify: PlanTierReverify = createPlanTierReverify()

  constructor(
    private readonly pool: AccountPoolManager,
    private readonly globalProxy: () => string = () => '',
    private readonly agyVersion: () => string | null = () => null,
    private readonly cliDeps: {
      bin?: () => string | null; preemptAutoUpdate?: () => boolean; viaCli?: () => boolean
      forceStaggerMs?: () => number; forceConcurrency?: () => number
      syncSlot?: (account: ManagedAccount) => boolean; respectExternalSignIn?: () => boolean; log?: (msg: string) => void
    } = {},
  ) {}

  private httpDeps(accountScope?: string): QuotaHttpDeps {
    return {
      agyVersion: () => this.agyVersion(), endpointHealth: this.endpointHealth,
      ...(accountScope ? { accountScope, onSummaryFailure: (f: QuotaSummaryFailure | null) => { this.summaryFailures.set(accountScope, f) } } : {}),
      getPreferredEndpointIndex: () => this.preferredEndpointIndex,
      setPreferredEndpointIndex: (i) => { this.preferredEndpointIndex = i },
      fetchSummaryEndpoint: (ep, t, p, s) => this.fetchSummaryEndpoint(ep, t, p, s),
      fetchUserQuotaEndpoint: (ep, t, p, s) => this.fetchUserQuotaEndpoint(ep, t, p, s),
    }
  }

  private tokenDeps(): QuotaTokenDeps {
    return {
      pool: this.pool, proxyFor: (a) => this.proxyFor(a), readSystemKeychainToken: () => this.readSystemKeychainToken(),
      getStoredToken: (a, allow) => this.getStoredToken(a, allow), persistRefreshedToken: (a, t, exp) => this.persistRefreshedToken(a, t, exp),
      readPrimaryCredential: (d) => readPrimaryCredential(d), writePrimaryCredential: (c, d) => writePrimaryCredential(c, d),
      parseCredentialDoc: (raw) => parseCredentialDoc(raw),
      ...(this.cliDeps.respectExternalSignIn === undefined ? {} : { respectExternalSignIn: this.cliDeps.respectExternalSignIn() }),
    }
  }

  private async spawnCliUsage(bin: string, account: ManagedAccount): Promise<Partial<Record<ModelFamily, FamilyQuotaInfo>> | null> {
    const env = buildAgyEnvWithProxy({ account, proxy: pickProxy(account.proxyUrl, this.globalProxy()) })
    const groups = await readAgyUsage({ bin, env, timeoutMs: 20_000, preemptAutoUpdate: this.cliDeps.preemptAutoUpdate?.() })
    if (groups === null) { this.cliUsageSkipUntil.set(account.id, Date.now() + CLI_USAGE_TIMEOUT_RETRY_MS); return null }
    this.cliUsageSkipUntil.delete(account.id)
    this.lastCliUsageGroups.set(account.id, groups)
    return usageGroupsToFamilies(groups)
  }

  private async readCliUsageFamilies(account: ManagedAccount): Promise<Partial<Record<ModelFamily, FamilyQuotaInfo>> | null> {
    const bin = this.cliDeps.bin?.()
    if (!bin || Date.now() < (this.cliUsageSkipUntil.get(account.id) ?? 0)) return null
    if (Boolean(account.dir && !account.systemHome)) {
      const canIsolate = supportsSshIsolation(this.agyVersion()) || (process.platform !== 'win32' && account.quotaUnavailable?.reason === 'no_summary_access')
      if (!canIsolate || !(await this.prepareCliToken(account, false))) return null
      return this.spawnCliUsage(bin, account)
    }
    let releaseMutex: (() => void) | null = null, releaseFileLock: (() => void) | null = null
    if (process.platform === 'win32') {
      try {
        releaseMutex = await credentialSlotMutex.acquire({ timeoutMs: 4_000, pollMs: 500, shouldProceed: () => true })
        releaseFileLock = await acquireCrossProcessSlotLock(this.pool.dir, { timeoutMs: 4_000, holder: 'quota-cli' })
      } catch { releaseMutex?.(); return null }
    }
    try {
      if (!(await this.cliSlotHoldsAccount(account)) || !(await this.prepareCliToken(account))) return null
      return await this.spawnCliUsage(bin, account)
    } finally {
      try { releaseFileLock?.() } catch {}
      releaseMutex?.()
    }
  }

  private readCliPlanTier(account: ManagedAccount): Promise<AccountPlanTier | null> {
    return probeCliPlanTierWithGate({
      account, bin: this.cliDeps.bin?.(), agyVersion: this.agyVersion(),
      env: buildAgyEnvWithProxy({ account, proxy: pickProxy(account.proxyUrl, this.globalProxy()) }),
      preemptAutoUpdate: this.cliDeps.preemptAutoUpdate?.() !== false, skipUntil: this.acpTierSkipUntil, poolDir: this.pool.dir,
      cliSlotHoldsAccount: (a) => this.cliSlotHoldsAccount(a), prepareCliToken: (a, sync) => this.prepareCliToken(a, sync),
    }).then((tier) => { if (tier !== null) this.planTierReverify.markVerified(account.id); return tier })
  }

  prepareIsolatedCliToken(account: ManagedAccount): Promise<boolean> { return this.prepareCliToken(account, false) }

  private async readCliLoadedToken(account: ManagedAccount): Promise<StoredToken | null> {
    if (cliTokenSource(process.platform, account) === 'slot') {
      const slot = await this.readSystemKeychainToken()
      if (slot && (slot.accessToken || slot.refreshToken)) return slot
    }
    return this.getStoredToken(account, true)
  }

  private async prepareCliToken(account: ManagedAccount, withSlotSync = true): Promise<boolean> {
    const syncSlot = withSlotSync ? this.cliDeps.syncSlot : undefined
    return prepareCliTokenImpl({
      readStored: () => this.readCliLoadedToken(account),
      refresh: async () => (await this.getValidAccessToken(account, CLI_TOKEN_SAFETY_MS)) !== null,
      ...(syncSlot === undefined ? {} : { syncSlot: () => syncSlot(account) }),
      ...(this.cliDeps.log === undefined ? {} : { log: this.cliDeps.log }),
    })
  }

  private async cliSlotHoldsAccount(account: ManagedAccount): Promise<boolean> {
    const slot = await this.readSystemKeychainToken()
    if (slot === null) return false
    const stored = await this.getStoredToken(account, false)
    if (stored !== null) return sameCredentialGrant(slot, stored)
    if (account.systemHome && process.platform !== 'win32') {
      for (const other of this.pool.getAccounts()) {
        if (other.id === account.id || !other.dir || other.systemHome) continue
        const sib = await this.getStoredToken(other, false)
        if (sib !== null && sameCredentialGrant(slot, sib)) return false
      }
      return true
    }
    return false
  }

  private proxyFor(account: ManagedAccount): string | undefined { return pickProxy(account.proxyUrl, this.globalProxy()) }
  private getTokenFilePath(account: ManagedAccount): string { return quotaTokenFilePath(account) }
  protected async readSystemKeychainToken(): Promise<StoredToken | null> { return readSystemKeychainTokenImpl() }
  async getStoredToken(account: ManagedAccount, allowKeychainFallback = true): Promise<StoredToken | null> { return getStoredTokenImpl(this.tokenDeps(), account, allowKeychainFallback) }
  private persistRefreshedToken(account: ManagedAccount, tokens: RefreshedTokenInput, expectedRefreshToken?: string): void { persistRefreshedTokenImpl(this.tokenDeps(), account, tokens, expectedRefreshToken) }
  async getValidAccessToken(account: ManagedAccount, minValidityMs?: number): Promise<string | null> { return getValidAccessTokenImpl(this.tokenDeps(), account, this.tokenRefreshInFlight, minValidityMs) }
  private isCurrentAccountGrant(account: ManagedAccount, refreshToken: string): boolean { return isCurrentAccountGrantImpl(this.tokenDeps(), account, refreshToken) }
  async fetchUserInfo(accessToken: string, proxyUrl?: string, accountScope?: string): Promise<{ email?: string; name?: string } | null> { return fetchUserInfoImpl(accessToken, proxyUrl, accountScope) }
  protected async fetchSummaryEndpoint(endpoint: string, accessToken: string, proxyUrl?: string, accountScope?: string): Promise<Response> { return requestQuotaSummaryEndpoint(endpoint, accessToken, proxyUrl, this.agyVersion(), accountScope) }
  async fetchQuotaSummary(accessToken: string, proxyUrl?: string, accountScope?: string): Promise<QuotaSummaryResponse | null> { return fetchQuotaSummaryImpl(this.httpDeps(accountScope), accessToken, proxyUrl) }
  protected async fetchUserQuotaEndpoint(endpoint: string, accessToken: string, proxyUrl?: string, accountScope?: string): Promise<Response> { return requestUserQuotaEndpoint(endpoint, accessToken, proxyUrl, this.agyVersion(), accountScope) }
  async fetchUserQuota(accessToken: string, proxyUrl?: string, accountScope?: string): Promise<UserQuotaResponse | null> { return fetchUserQuotaImpl(this.httpDeps(accountScope), accessToken, proxyUrl) }
  async fetchAvailableModels(accessToken: string, proxyUrl?: string, accountScope?: string): Promise<DiscoveredModelsResponse | null> { return fetchAvailableModelsImpl(this.httpDeps(accountScope), accessToken, proxyUrl) }

  private addRefreshing(id: string): void { this.refreshingCounts.set(id, (this.refreshingCounts.get(id) ?? 0) + 1) }
  private removeRefreshing(id: string): void { const p = this.refreshingCounts.get(id) ?? 0; if (p <= 1) this.refreshingCounts.delete(id); else this.refreshingCounts.set(id, p - 1) }
  refreshingAccounts(): string[] { return [...this.refreshingCounts.keys()] }
  isRefreshingAll(): boolean { return this.refreshAllDepth > 0 }

  async refreshAccountQuota(account: ManagedAccount, force = false): Promise<Partial<Record<ModelFamily, FamilyQuotaInfo>> | null> {
    if (force) this.addRefreshing(account.id)
    this.summaryFailures.delete(account.id)
    try { return await this.runQuotaPipeline(account, force) }
    finally { if (force) this.removeRefreshing(account.id) }
  }

  private async runQuotaPipeline(account: ManagedAccount, force: boolean): Promise<Partial<Record<ModelFamily, FamilyQuotaInfo>> | null> {
    const deps: QuotaRefreshDeps = {
      pool: this.pool, shouldUseCli: () => this.cliDeps.viaCli?.() !== false, readCliUsageFamilies: (a) => this.readCliUsageFamilies(a),
      getValidAccessToken: (a) => this.getValidAccessToken(a), proxyFor: (a) => this.proxyFor(a),
      fetchUserInfo: (t, p) => this.fetchUserInfo(t, p, account.id), fetchQuotaSummary: (t, p) => this.fetchQuotaSummary(t, p, account.id),
      fetchAvailableModels: (t, p) => this.fetchAvailableModels(t, p, account.id), fetchUserQuota: (t, p) => this.fetchUserQuota(t, p, account.id),
      getTokenFilePath: (a) => this.getTokenFilePath(a), detectEmailFromLogs: (h) => detectEmailFromAgyLogs(h),
      readPrimaryCredential: (d) => readPrimaryCredential(d), writePrimaryCredential: (c, d) => writePrimaryCredential(c, d),
      credentialFingerprint: (r) => credentialFingerprint(r), summaryFailure: () => this.summaryFailures.get(account.id) ?? null,
      lastCliUsageGroups: () => this.lastCliUsageGroups.get(account.id), readCliPlanTier: (a) => this.readCliPlanTier(a),
      planTierReverifyDue: (a) => this.planTierReverify(a.id),
    }
    return refreshAccountQuotaPipeline(deps, account, force)
  }

  async refreshAllQuotas(force = false): Promise<void> {
    if (force) this.refreshAllDepth++
    try { await sweepPoolQuotas(this.sweepDeps(force), force) }
    finally { if (force) this.refreshAllDepth = Math.max(0, this.refreshAllDepth - 1) }
  }

  async reverifyFlaggedAccounts(): Promise<void> { await reverifyFlaggedAccounts(this.sweepDeps()) }

  private sweepDeps(trackForceProgress = false): PoolSweepDeps {
    const pending = new Set<string>()
    return {
      pool: this.pool, refreshAccountQuota: (a, f) => this.refreshAccountQuota(a, f), proxyOf: (a) => this.proxyFor(a),
      detectEmailFromLogs: (h) => detectEmailFromAgyLogs(h), readStoredPrimaryEmail: () => readPrimaryCredential(this.pool.dir)?.email, systemHome: () => homedir(),
      ...(this.cliDeps.forceStaggerMs === undefined ? {} : { forceStaggerMs: this.cliDeps.forceStaggerMs }),
      ...(this.cliDeps.forceConcurrency === undefined ? {} : { forceConcurrency: this.cliDeps.forceConcurrency }),
      ...(trackForceProgress ? {
        onSweepStart: (accs) => { for (const a of accs) if (!pending.has(a.id)) { pending.add(a.id); this.addRefreshing(a.id) } },
        onAccountDone: (a) => { if (pending.delete(a.id)) this.removeRefreshing(a.id) },
      } : {}),
    }
  }
}
