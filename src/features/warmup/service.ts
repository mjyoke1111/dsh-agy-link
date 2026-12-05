import { accountPollSuppressed, modelFamilyOf, type ManagedAccount } from '../../common/pool-types.ts'
import { isAccountCriticalAuth, isFamilyCooling } from '../../common/quota-bench.ts'
import type { PluginConfig } from '../../common/types.ts'
import type { WarmupAccountSummary, WarmupAuditEntry, WarmupLastRunSnapshot, WarmupStatusSnapshot } from '../../common/warmup-types.ts'
import type { AccountPoolManager } from '../../host/pool.ts'
import type { QuotaService } from '../../host/quota.ts'
import { deriveWarmupAccountStates, summarizeAccountOutcome, type AccountWarmupOutcome } from './account-state.ts'
import { WarmupHistoryStore } from './history.ts'
import { runWarmupProbe, type WarmupCliDeps, type WarmupProbeContext, type WarmupProbeResult } from './probe.ts'
import { detectSlidingIdleReset, isDailyScheduleDue, isIntervalScheduleDue, localDayKey, type ResetObservation } from './schedule.ts'
import { FAILURE_BACKOFF_MS, FOUR_HOURS_MS, isModelUnavailableError, planWarmupTargets, skippedWarmupResult, warmupAccountGapMs, warmupDelayMs, type WarmupResult, type WarmupTarget } from './policy.ts'

const MAX_RECENT_HISTORY = 50

function summarizeWarmupRun(scope: 'all' | string, startedAt: number, results: readonly WarmupResult[]): WarmupLastRunSnapshot {
  const byAccount = new Map<string, WarmupAccountSummary>()
  let succeeded = 0, skipped = 0, failed = 0
  for (const r of results) {
    let e = byAccount.get(r.accountId)
    if (!e) { e = { accountId: r.accountId, alias: r.alias || r.email || r.accountId, probed: 0, succeeded: 0, skipped: 0, failed: 0 }; byAccount.set(r.accountId, e) }
    if (r.skipped) {
      e.skipped++; skipped++
      if (e.probed === 0 && !e.skipReason && r.skipReason) e.skipReason = r.skipReason
    } else if (r.success) {
      e.probed++; e.succeeded++; succeeded++; delete e.skipReason
    } else {
      e.probed++; e.failed++; failed++; delete e.skipReason
      if (r.error) e.lastError = r.error
    }
  }
  return { scope, startedAt, finishedAt: Date.now(), succeeded, skipped, failed, accounts: [...byAccount.values()] }
}

export class WarmupService {
  readonly history: WarmupHistoryStore
  private activeScope: 'all' | string | null = null
  private activeAccountIds: string[] = []
  private currentAccountId: string | null = null
  private activeStartedAt: number | null = null
  private activeCompleted = 0
  private activeTotal = 0
  private lastRun: WarmupLastRunSnapshot | null = null
  private readonly recentHistory: WarmupAuditEntry[] = []
  private readonly resetObservations = new Map<string, ResetObservation>()
  private readonly slidingIdleKeys = new Set<string>()
  private readonly lastAccountOutcomes = new Map<string, AccountWarmupOutcome>()

  constructor(
    private readonly pool: AccountPoolManager,
    private readonly _quota?: QuotaService,
    private readonly globalProxy: () => string = () => '',
    private readonly _agyVersion: () => string | null = () => null,
    private readonly config: () => PluginConfig = () => ({} as PluginConfig),
    private readonly log: (msg: string) => void = () => undefined,
    historyStore?: WarmupHistoryStore,
    private readonly cliDeps: WarmupCliDeps = {},
  ) {
    this.history = historyStore ?? new WarmupHistoryStore()
  }

  private probeContext(): WarmupProbeContext {
    const q = this._quota
    return {
      pool: this.pool, cfg: this.config, proxy: this.globalProxy, agyVersion: this._agyVersion, log: this.log,
      ...(typeof q?.getValidAccessToken === 'function' ? { prepareToken: async (acc: ManagedAccount) => (await q.getValidAccessToken(acc, 5 * 60_000)) !== null } : {}),
      ...(this.cliDeps.bin !== undefined ? { bin: this.cliDeps.bin } : {}),
    }
  }

  private clearActive(): void {
    this.activeScope = null; this.activeAccountIds = []; this.currentAccountId = null
    this.activeStartedAt = null; this.activeCompleted = 0; this.activeTotal = 0
  }

  async probeModel(account: ManagedAccount, modelName: string): Promise<WarmupProbeResult> {
    return runWarmupProbe(this.probeContext(), this.cliDeps, account, modelName)
  }

  private async warmupExplicitModel(account: ManagedAccount, model: string, force: boolean, now: number): Promise<WarmupResult> {
    const manualKey = `${account.email || account.id}:${model}:100`, failKey = `${manualKey}:failed`
    if (!force && this.history.checkCooldown(manualKey, FOUR_HOURS_MS, now)) return skippedWarmupResult(account, model, 'Model in 4-hour warmup cooldown')
    if (!force && this.history.checkCooldown(failKey, FAILURE_BACKOFF_MS, now)) return skippedWarmupResult(account, model, 'Recent warmup attempt failed; retrying after backoff')
    this.log(`[Warmup] probing ${model} via agy CLI for account ${account.id}...`)
    const res = await this.probeModel(account, model)
    if (res.ok) {
      this.history.record(manualKey, now)
      const fam = modelFamilyOf(model)
      if (fam !== 'unknown') this.pool.recordSuccess?.(account.id, fam)
      this.pool.recordModelSuccess?.(account.id, model)
    } else this.history.record(failKey, now)
    return { accountId: account.id, alias: account.alias, email: account.email, model, success: res.ok, status: res.status, error: res.error, durationMs: res.durationMs, ...(res.terminal ? { terminal: true } : {}) }
  }

  private pushAudit(entry: WarmupAuditEntry): void {
    this.recentHistory.unshift(entry)
    if (this.recentHistory.length > MAX_RECENT_HISTORY) this.recentHistory.length = MAX_RECENT_HISTORY
  }

  private observeWindow(key: string, resetTimeIso: string | undefined, fraction: number | undefined, observedAtMs: number): void {
    if (!resetTimeIso || fraction === undefined) return
    const prev = this.resetObservations.get(key)
    if (prev && prev.observedAtMs === observedAtMs && prev.resetTimeIso === resetTimeIso) return
    const curr: ResetObservation = { resetTimeIso, observedAtMs, remainingFraction: fraction }
    if (detectSlidingIdleReset(prev, curr)) this.slidingIdleKeys.add(key)
    else if (fraction < 0.999) this.slidingIdleKeys.delete(key)
    this.resetObservations.set(key, curr)
  }

  observeAccountQuotas(account: ManagedAccount, now = Date.now()): ReadonlySet<string> {
    const id = account.email || account.id
    for (const [fam, q] of Object.entries(account.quotas ?? {})) {
      if (!q) continue
      const obsAt = typeof q.updatedAt === 'number' && Number.isFinite(q.updatedAt) && q.updatedAt > 0 ? q.updatedAt : now
      this.observeWindow(`${id}:${fam}:weekly`, q.weeklyResetTime, q.weeklyFraction, obsAt)
      this.observeWindow(`${id}:${fam}:5h`, q.resetTime, q.remainingFraction, obsAt)
    }
    return this.slidingIdleKeys
  }

  private async runWarmupTargets(account: ManagedAccount, targets: readonly WarmupTarget[], now: number, trigger: WarmupAuditEntry['trigger'] = 'auto'): Promise<WarmupResult[]> {
    const results: WarmupResult[] = [], id = account.email || account.id
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i]!, win = t.window ?? 'weekly'
      this.log(`[Warmup] ${win} CLI warmup for ${t.model} @ ${account.id} (${t.family})...`)
      const res = await this.probeModel(account, t.model)
      if (res.ok) {
        for (const k of [t.historyKey, ...(t.extraHistoryKeys ?? [])]) { this.history.record(k, now); this.slidingIdleKeys.delete(k) }
        this.history.record(`${id}:${t.model}:100`, now)
        this.history.delete(t.failureKey)
        this.history.deleteByPrefix(`${id}:${t.family}:parked`)
        this.pool.recordSuccess?.(account.id, t.family)
        this.pool.recordModelSuccess?.(account.id, t.model)
      } else if (isModelUnavailableError(res.error ?? '')) {
        this.history.record(`${id}:${t.family}:parked`, now)
        this.history.record(`${id}:${t.family}:parked:${t.model}`, now)
        this.log(`[Warmup] ${t.model} is unavailable upstream — parking ${t.family} for 24h`)
      } else this.history.record(t.failureKey, now)
      this.pushAudit({
        timestamp: Date.now(), accountId: account.id, alias: account.alias || account.email || account.id, model: t.model,
        window: win, trigger: t.slidingIdle ? 'sliding-idle' : trigger, success: res.ok, durationMs: res.durationMs, ...(res.error ? { error: res.error } : {}),
      })
      results.push({ accountId: account.id, alias: account.alias, email: account.email, model: t.model, success: res.ok, status: res.status, error: res.error, durationMs: res.durationMs, ...(res.terminal ? { terminal: true } : {}) })
      if (res.terminal) break
      if (i < targets.length - 1) await this.pause(warmupDelayMs())
    }
    return results
  }

  private pause(ms: number): Promise<void> { return this.cliDeps.sleep ? this.cliDeps.sleep(ms) : new Promise((r) => setTimeout(r, ms)) }

  private discoveredCatalogModels(accountId: string): readonly { id: string }[] | undefined {
    const cat = this.pool.catalogForAccount?.(accountId)
    return cat?.source === 'discovered' && cat.models?.length ? cat.models : undefined
  }

  isRunning(): boolean { return this.activeScope !== null }

  status(): WarmupStatusSnapshot {
    return {
      running: this.activeScope !== null, scope: this.activeScope, activeAccountIds: [...this.activeAccountIds],
      currentAccountId: this.currentAccountId, startedAt: this.activeStartedAt, completed: this.activeCompleted, total: this.activeTotal,
      lastRun: this.lastRun ? { ...this.lastRun, accounts: this.lastRun.accounts.map((a) => ({ ...a })) } : null,
      recentHistory: this.recentHistory.map((e) => ({ ...e })),
      accountStates: deriveWarmupAccountStates({
        accounts: this.pool.getAccounts(), slidingIdleKeys: this.slidingIdleKeys,
        historyEntries: this.history.entriesSnapshot(), outcomes: this.lastAccountOutcomes,
        catalogModelsFor: (id) => this.discoveredCatalogModels(id),
      }),
    }
  }

  async warmupAccount(account: ManagedAccount, options: { force?: boolean; model?: string; ignoreFailureBackoff?: boolean; trigger?: WarmupAuditEntry['trigger']; now?: number; maxProbes?: number; nested?: boolean } = {}): Promise<WarmupResult[]> {
    const now = options.now ?? Date.now(), trigger: WarmupAuditEntry['trigger'] = options.trigger ?? (options.force ? 'manual' : 'auto')
    if (!options.nested && this.activeScope !== null) return [skippedWarmupResult(account, options.model ?? 'default', 'Warmup run already in progress')]
    const standalone = !options.nested
    if (standalone) { this.activeScope = account.id; this.activeAccountIds = [account.id]; this.currentAccountId = account.id; this.activeStartedAt = now; this.activeCompleted = 0; this.activeTotal = 1 }
    let results: WarmupResult[] = []
    try {
      if (!account.enabled) return (results = [skippedWarmupResult(account, options.model ?? 'default', 'Account is disabled')])
      if (isAccountCriticalAuth(account)) return (results = [skippedWarmupResult(account, options.model ?? 'default', 'Account requires authentication')])
      if (!options.force && accountPollSuppressed(account, now)) return (results = [skippedWarmupResult(account, options.model ?? 'default', 'Account quota summary unavailable')])
      if (options.model) {
        const fam = modelFamilyOf(options.model)
        if (!options.force && isFamilyCooling(account, fam, now)) return (results = [skippedWarmupResult(account, options.model, `${fam} family is cooling down`)])
        const single = await this.warmupExplicitModel(account, options.model, options.force === true, now)
        if (!single.skipped) this.pushAudit({ timestamp: Date.now(), accountId: account.id, alias: account.alias || account.email || account.id, model: single.model, window: 'manual', trigger, success: single.success, durationMs: single.durationMs, ...(single.error ? { error: single.error } : {}) })
        return (results = [single])
      }
      this.observeAccountQuotas(account, now)
      const cfg = this.config()
      const plan = planWarmupTargets({
        account, force: options.force === true, ignoreFailureBackoff: options.ignoreFailureBackoff === true,
        configuredModels: cfg.warmupModels, catalogModels: this.discoveredCatalogModels(account.id),
        windows: cfg.warmupWindows ?? 'weekly', slidingIdleKeys: this.slidingIdleKeys, now,
        isCoolingDown: (k, ms) => this.history.checkCooldown(k, ms, now),
        hasModelSpecificPark: (id, fam) => this.history.hasPrefix(`${id}:${fam}:parked:`),
      })
      if (plan.kind === 'skip') return (results = [skippedWarmupResult(account, plan.model, plan.reason, true)])
      const cap = options.maxProbes
      const planned = cap && cap > 0 && plan.targets.length > cap ? plan.targets.slice(0, cap) : plan.targets
      const deferred = cap && cap > 0 && plan.targets.length > cap ? plan.targets.slice(cap) : []
      results = await this.runWarmupTargets(account, planned, now, trigger)
      for (const d of deferred) results.push(skippedWarmupResult(account, d.model, 'Run probe budget exhausted'))
      return results
    } finally {
      const outcome = summarizeAccountOutcome(results, Date.now())
      if (outcome) this.lastAccountOutcomes.set(account.id, outcome)
      if (standalone) { this.lastRun = summarizeWarmupRun(account.id, now, results); this.clearActive() }
    }
  }

  async warmupAllAccounts(options: { force?: boolean; ignoreFailureBackoff?: boolean; trigger?: WarmupAuditEntry['trigger']; now?: number } = {}): Promise<WarmupResult[]> {
    if (this.activeScope !== null) return []
    const startedAt = options.now ?? Date.now()
    const accounts = this.pool.getAccounts().filter((a) => a.enabled && !isAccountCriticalAuth(a) && (options.force || !accountPollSuppressed(a, startedAt)))
    const allResults: WarmupResult[] = []
    this.activeScope = 'all'; this.activeAccountIds = accounts.map((a) => a.id); this.currentAccountId = null
    this.activeStartedAt = startedAt; this.activeCompleted = 0; this.activeTotal = accounts.length
    try {
      const budget = Math.max(0, this.config().warmupMaxProbesPerRun ?? 0)
      let probesRan = 0
      for (let i = 0; i < accounts.length; i++) {
        const acc = accounts[i]!
        if (budget > 0 && probesRan >= budget) {
          for (const rest of accounts.slice(i)) allResults.push(skippedWarmupResult(rest, 'default', 'Run probe budget exhausted'))
          this.activeCompleted = accounts.length
          this.log(`[Warmup] probe budget ${budget} reached — ${accounts.length - i} account(s) deferred to the next run`)
          break
        }
        this.currentAccountId = acc.id
        const remainingBudget = budget > 0 ? Math.max(1, budget - probesRan) : undefined
        const res = await this.warmupAccount(acc, { ...options, now: options.now ?? Date.now(), nested: true, ...(remainingBudget !== undefined ? { maxProbes: remainingBudget } : {}) })
        allResults.push(...res)
        probesRan += res.filter((r) => !r.skipped).length
        this.activeCompleted = i + 1
        if (res.some((r) => r.terminal === true)) {
          this.log('[agy-link] warmup: terminal TOS_VIOLATION detected — halting remaining pool warmup as sweep protection')
          break
        }
        if (i < accounts.length - 1 && (budget === 0 || probesRan < budget) && res.some((r) => !r.skipped)) await this.pause(warmupAccountGapMs())
      }
      return allResults
    } finally {
      this.lastRun = summarizeWarmupRun('all', startedAt, allResults)
      this.clearActive()
    }
  }

  async runScheduledWarmup(now = Date.now()): Promise<WarmupResult[]> {
    const cfg = this.config()
    if (!cfg.autoWarmup || this.isRunning() || this.cliDeps.isBusy?.()) return []
    const dailyTime = (cfg.warmupDailyTime ?? '').trim(), intervalHours = cfg.warmupIntervalHours ?? 0
    if (dailyTime !== '' || intervalHours > 0) {
      const todayKey = localDayKey(now, cfg.warmupTimezone ?? '')
      const firedKey = (d: string) => `schedule:daily:${d}`
      const daily = dailyTime !== '' ? isDailyScheduleDue({ dailyTime, timezone: cfg.warmupTimezone ?? '', now, lastFiredDayKey: this.history.lastRecordedAt(firedKey(todayKey)) !== undefined ? todayKey : null }) : { due: false, dayKey: '' }
      const intervalDue = isIntervalScheduleDue({ intervalHours, now, lastRunAt: this.history.lastRecordedAt('schedule:interval') ?? null })
      if (!daily.due && !intervalDue) {
        for (const acc of this.pool.getAccounts()) this.observeAccountQuotas(acc, now)
        return []
      }
      if (daily.due && daily.dayKey) this.history.record(firedKey(daily.dayKey), now)
      if (intervalDue) this.history.record('schedule:interval', now)
      return this.warmupAllAccounts({ force: false, trigger: daily.due ? 'daily' : 'interval', now })
    }
    return this.warmupAllAccounts({ force: false, trigger: 'auto', now })
  }
}
