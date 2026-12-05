// Model discovery cache & per-account projection (pure parsing lives in ../domain/models/parse.ts).
import { writeFileAtomicSync } from '../common/atomic-write.ts'
import { clearFastIoCaches, readJsonCached } from '../common/fast-io.ts'
import type { FallbackModelDef } from '../common/types.ts'
import { accountHasArgon, isArgonModel, type ManagedAccount } from '../common/pool-types.ts'
import { isAccountCriticalAuth } from '../common/quota-bench.ts'
import { staggerJitterMs } from '../domain/quota/identity.ts'
import { buildFallbackCatalog, foldEfforts, isUnauthenticatedModelsFallback, parseModelsOutput, sameCatalogEntry, sanitizeCatalogEntries, type Catalog, type CatalogEntry } from '../domain/models/parse.ts'
import type { AccountPoolManager } from './pool.ts'

export { accountHasArgon, isArgonModel }
export { buildFallbackCatalog, defaultEffortFor, findEntry, foldEfforts, isUnauthenticatedModelsFallback, parseModelsOutput, resolveModelSlug, sanitizeCatalogEntries, type Catalog, type CatalogEntry, type RawModel } from '../domain/models/parse.ts'
export type DiscoverFn = (signal?: AbortSignal, accountId?: string) => Promise<{ stdout: string; stderr: string; accountId?: string }>
export interface ModelCatalogOptions { cacheFile?: string; agyVersion?: () => string | null; staggerMs?: () => number }
interface PersistedCatalogDisk { version: 1; agyVersion?: string | null; current?: Catalog; accounts?: Record<string, Catalog> }

export const poolHasArgon = (pool?: AccountPoolManager | null, catalog?: ModelCatalog): boolean =>
  !!pool && pool.getAccounts().some((acc) => acc.enabled && accountHasArgon(acc, pool, catalog?.getAccountCatalog(acc.id)))

export class ModelCatalog {
  private current: Catalog
  private readonly fallbackModels: readonly CatalogEntry[]
  private readonly accountCatalogs = new Map<string, Catalog>()
  private readonly refreshingByKey = new Map<string, Promise<void>>()
  private static readonly FALLBACK_RETRY_MS = 60_000
  private lastAttemptAt = 0
  private readonly accountAttemptAt = new Map<string, number>()
  private persistedAgyVersion: string | null = null

  constructor(
    private readonly discover: DiscoverFn, fallbackDefs: readonly FallbackModelDef[],
    private readonly ttlMs: number, private readonly onUpdate?: () => void, private readonly options: ModelCatalogOptions = {},
  ) {
    this.fallbackModels = buildFallbackCatalog(fallbackDefs)
    this.current = { source: 'fallback', models: [...this.fallbackModels], discoveredAt: 0 }
    this.hydrateFromDisk()
  }

  private sanitizePersisted(cat: Catalog | undefined): Catalog | null {
    if (!cat || cat.source !== 'discovered' || !Array.isArray(cat.models)) return null
    const rawEntries = sanitizeCatalogEntries(cat.models).entries
    if (rawEntries.length === 0) return null
    return {
      source: 'discovered',
      models: rawEntries.map((e) => ({ id: e.id, name: e.name, efforts: e.efforts.length === 0 ? null : e.efforts })),
      discoveredAt: typeof cat.discoveredAt === 'number' && Number.isFinite(cat.discoveredAt) ? cat.discoveredAt : 0,
    }
  }

  private hydrateFromDisk(): void {
    if (!this.options.cacheFile) return
    const parsed = readJsonCached<PersistedCatalogDisk | null>(this.options.cacheFile, null)
    if (!parsed || parsed.version !== 1) return
    const liveVer = this.options.agyVersion?.() ?? null
    if (liveVer && parsed.agyVersion && parsed.agyVersion !== liveVer) return
    this.persistedAgyVersion = parsed.agyVersion ?? null
    const cur = this.sanitizePersisted(parsed.current)
    if (cur) this.current = cur
    if (parsed.accounts && typeof parsed.accounts === 'object') {
      for (const [accId, rawCat] of Object.entries(parsed.accounts)) {
        const valid = this.sanitizePersisted(rawCat)
        if (valid) this.accountCatalogs.set(accId, valid)
      }
    }
  }

  private persistToDisk(): void {
    const file = this.options.cacheFile
    if (!file) return
    try {
      const accounts: Record<string, Catalog> = {}
      for (const [accId, cat] of this.accountCatalogs) if (cat.source === 'discovered' && cat.models.length > 0) accounts[accId] = cat
      this.persistedAgyVersion = this.options.agyVersion?.() ?? this.persistedAgyVersion
      const doc: PersistedCatalogDisk = { version: 1, agyVersion: this.persistedAgyVersion, ...(this.current.source === 'discovered' ? { current: this.current } : {}), accounts }
      writeFileAtomicSync(file, JSON.stringify(doc, null, 2), 0o600)
      clearFastIoCaches()
    } catch { /* best-effort */ }
  }

  syncAgyVersion(liveVersion: string | null): void {
    if (!liveVersion) return
    if (this.persistedAgyVersion && this.persistedAgyVersion !== liveVersion) {
      this.accountCatalogs.clear()
      this.current = { source: 'fallback', models: [...this.fallbackModels], discoveredAt: 0 }
      this.persistedAgyVersion = liveVersion
      this.persistToDisk()
      return
    }
    if (this.persistedAgyVersion !== liveVersion) {
      this.persistedAgyVersion = liveVersion
      if (this.current.source === 'discovered' || this.accountCatalogs.size > 0) this.persistToDisk()
    }
  }

  getAllKnownModels(accounts: readonly ManagedAccount[] = []): readonly CatalogEntry[] {
    const list: CatalogEntry[] = [], seen = new Set<string>()
    const add = (entries: readonly CatalogEntry[]) => { for (const m of entries) if (m?.id && !seen.has(m.id)) { seen.add(m.id); list.push(m) } }
    if (this.current.source === 'discovered') add(this.current.models)
    for (const acc of accounts) if (acc.enabled) { const cat = this.accountCatalogs.get(acc.id); if (cat?.source === 'discovered') add(cat.models) }
    if (list.length === 0) add(this.fallbackModels)
    return list
  }

  getUnion(accounts: readonly ManagedAccount[] = [], pool?: AccountPoolManager | null): readonly CatalogEntry[] {
    if (accounts.length === 0 && !pool) return this.current.models
    const hasAnyArgon = pool ? poolHasArgon(pool, this) : accounts.some((a) => accountHasArgon(a, pool, this.getAccountCatalog(a.id)))
    return this.getAllKnownModels(accounts).filter((e) => !(isArgonModel(e.id) && !hasAnyArgon))
  }

  getModelsForAccount(acc: ManagedAccount, pool?: AccountPoolManager | null): readonly CatalogEntry[] {
    const accountCat = this.accountCatalogs.get(acc.id)
    if (accountCat?.source === 'discovered' && accountCat.models.length > 0) return accountCat.models
    const hasArgon = accountHasArgon(acc, pool, this.getAccountCatalog(acc.id))
    if (this.current.source === 'discovered' && this.current.models.length > 0) {
      const filtered = this.current.models.filter((m) => !(isArgonModel(m.id) && !hasArgon))
      if (hasArgon && !filtered.some((m) => isArgonModel(m.id))) {
        const seen = new Set(filtered.map((m) => m.id)), extra: CatalogEntry[] = []
        for (const cat of this.accountCatalogs.values()) if (cat.source === 'discovered') for (const m of cat.models) if (isArgonModel(m.id) && !seen.has(m.id)) { seen.add(m.id); extra.push(m) }
        for (const m of this.fallbackModels) if (isArgonModel(m.id) && !seen.has(m.id)) { seen.add(m.id); extra.push(m) }
        if (extra.length > 0) return [...extra, ...filtered]
      }
      return filtered
    }
    return this.fallbackModels.filter((m) => !(isArgonModel(m.id) && !hasArgon))
  }

  get(accountId?: string): Catalog { return (accountId && this.accountCatalogs.get(accountId)) || this.current }
  getAccountCatalog(accountId?: string): Catalog | undefined { return accountId ? this.accountCatalogs.get(accountId) : undefined }
  hasAccountCatalog(accountId: string): boolean { return this.accountCatalogs.has(accountId) }

  advertisedEfforts(modelId: string): readonly string[] {
    const out = new Set<string>()
    for (const cat of [this.current, ...this.accountCatalogs.values()]) {
      if (cat.source !== 'discovered') continue
      for (const m of cat.models) if (m.id === modelId && Array.isArray(m.efforts)) for (const e of m.efforts) if (typeof e === 'string' && e) out.add(e)
    }
    return [...out]
  }

  ingestAcpModels(modelIds: readonly string[], accountId?: string): void {
    const clean = modelIds.map((id) => (typeof id === 'string' ? id.trim() : '')).filter(Boolean)
    const folded = clean.length ? foldEfforts(clean.map((slug) => ({ slug, label: slug }))) : []
    if (folded.length === 0) return
    const target = accountId ? this.accountCatalogs.get(accountId) : this.current
    const existing = target?.source === 'discovered' ? target.models : []
    const byId = new Map(existing.map((e, i) => [e.id, { entry: e, idx: i }]))
    let changed = false
    const nextModels = [...existing]
    for (const entry of folded) {
      const prev = byId.get(entry.id)
      if (!prev) { byId.set(entry.id, { entry, idx: nextModels.length }); nextModels.push(entry); changed = true }
      else if (entry.efforts?.length) {
        const union = [...new Set([...(prev.entry.efforts ?? []), ...entry.efforts])]
        if (!prev.entry.efforts || union.length > prev.entry.efforts.length) {
          const merged: CatalogEntry = { ...prev.entry, efforts: union }
          byId.set(entry.id, { entry: merged, idx: prev.idx }); nextModels[prev.idx] = merged; changed = true
        }
      }
    }
    if (!changed) return
    const nextCat: Catalog = { source: 'discovered', models: nextModels, discoveredAt: Date.now() }
    if (accountId) { this.accountCatalogs.set(accountId, nextCat); if (this.current.source !== 'discovered') this.current = nextCat }
    else this.current = nextCat
    this.persistToDisk(); this.onUpdate?.()
  }

  private runSingleFlightRefresh(accountId?: string, announce = true): Promise<void> {
    const key = accountId ?? '__default__', inFlight = this.refreshingByKey.get(key)
    if (inFlight) return inFlight
    const job = this.refresh(accountId, announce).finally(() => { if (this.refreshingByKey.get(key) === job) this.refreshingByKey.delete(key) })
    this.refreshingByKey.set(key, job)
    return job
  }

  async refreshIfNeeded(accountId?: string): Promise<void> {
    const inFlight = this.refreshingByKey.get(accountId ?? '__default__')
    if (inFlight) return inFlight
    const now = Date.now(), accountCat = accountId ? this.accountCatalogs.get(accountId) : undefined
    if (!accountId || accountCat) {
      const targetCat = accountCat ?? this.current
      if (targetCat.source === 'discovered' && now - targetCat.discoveredAt < this.ttlMs) return
      const last = accountId ? (this.accountAttemptAt.get(accountId) ?? 0) : this.lastAttemptAt
      if (targetCat.source === 'fallback' && now - last < ModelCatalog.FALLBACK_RETRY_MS) return
    } else if (now - (this.accountAttemptAt.get(accountId) ?? 0) < ModelCatalog.FALLBACK_RETRY_MS) return
    if (accountId) this.accountAttemptAt.set(accountId, now)
    else this.lastAttemptAt = now
    return this.runSingleFlightRefresh(accountId, true)
  }

  async ensureAccountCatalog(accountId: string): Promise<Catalog> {
    if (accountId && !this.accountCatalogs.has(accountId)) await this.refreshIfNeeded(accountId)
    return this.get(accountId)
  }
  async forceRefresh(accountId?: string): Promise<Catalog> { await this.runSingleFlightRefresh(accountId, true); return this.get(accountId) }
  async forceRefreshAndNotify(accountId?: string): Promise<Catalog> {
    const had = accountId ? this.hasAccountCatalog(accountId) : true
    await this.runSingleFlightRefresh(accountId, false)
    if (had || (accountId ? this.hasAccountCatalog(accountId) : true)) this.onUpdate?.()
    return this.get(accountId)
  }

  async warmAccounts(accounts: readonly ManagedAccount[]): Promise<void> {
    const now = Date.now()
    const due = accounts.filter((acc) => {
      if (!acc.enabled || isAccountCriticalAuth(acc)) return false
      const cached = this.accountCatalogs.get(acc.id)
      return !(cached?.source === 'discovered' && now - cached.discoveredAt < this.ttlMs)
    })
    for (let i = 0; i < due.length; i++) {
      await this.runSingleFlightRefresh(due[i]!.id, false).catch(() => undefined)
      if (i < due.length - 1) {
        const delay = this.options.staggerMs?.() ?? (process.env.NODE_TEST_CONTEXT !== undefined ? 0 : staggerJitterMs())
        if (delay > 0) await new Promise((r) => setTimeout(r, delay))
      }
    }
  }

  private setRefreshError(accountId: string | undefined, msg: string): void {
    if (accountId) { const cat = this.accountCatalogs.get(accountId); if (cat) cat.lastError = msg }
    else this.current = { ...this.current, lastError: msg }
  }

  private async refresh(accountId?: string, announce = true): Promise<void> {
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 30_000)
    try {
      const { stdout, stderr, accountId: probedAccountId } = await this.discover(ac.signal, accountId)
      if (isUnauthenticatedModelsFallback(stdout, stderr)) return this.setRefreshError(accountId, 'agy models returned unauthenticated fallback output')
      const raw = parseModelsOutput(stdout)
      if (raw.length === 0) return this.setRefreshError(accountId, 'agy models returned no entries')
      const newModels = foldEfforts(raw), newCatalog: Catalog = { source: 'discovered', models: newModels, discoveredAt: Date.now() }
      const prev = accountId ? (this.accountCatalogs.get(accountId) ?? { source: 'fallback' as const, models: [], discoveredAt: 0 }) : this.current
      const changed = prev.source !== 'discovered' || prev.models.length !== newModels.length || prev.models.some((m, i) => !sameCatalogEntry(m, newModels[i]))
      if (accountId) { this.accountCatalogs.set(accountId, newCatalog); if (this.current.source !== 'discovered') this.current = newCatalog }
      else { this.current = newCatalog; if (probedAccountId) this.accountCatalogs.set(probedAccountId, newCatalog) }
      this.persistToDisk()
      if (changed && announce) this.onUpdate?.()
    } catch (err) { this.setRefreshError(accountId, err instanceof Error ? err.message : String(err)) }
    finally { clearTimeout(timer) }
  }
}
