import type { LlmModelInfo, LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import { PROVIDER_ID, type PluginConfig, defaultConfig } from '../common/types.ts'
import { modelMatches, type ManagedAccount } from '../common/pool-types.ts'
import type { AccountPoolManager } from '../host/pool.ts'
import { defaultEffortFor, findEntry, sanitizeCatalogEntries, type CatalogEntry, type ModelCatalog } from '../host/models.ts'
import { effortLabel, normalizeEfforts } from '../common/reasoning.ts'
import { isOrchestratorModel } from '../common/orchestrator.ts'
import { mergeCatalogWithQuotaModels, quotaCatalogForAccount } from '../domain/models/quota-catalog.ts'
import { learnedContextWindow } from '../features/acp/context-window.ts'

const SHIPPED_DEFAULT_CONTEXT_WINDOW = defaultConfig().contextWindowDefault
const MODALITIES = ['text', 'image'] as const

export interface ModelResolutionDeps {
  catalog: ModelCatalog
  pool?: AccountPoolManager
  getConfig: () => PluginConfig
  isEffortUnsupported: (model: string) => boolean
  warnOnce: (key: string, message: string) => void
}

export function activeAccount(deps: ModelResolutionDeps): ManagedAccount | undefined {
  const pool = deps.pool
  if (!pool) return undefined
  const activeId = pool.getActiveAccountId('google') ?? pool.getPoolData().lastActiveAccountId ?? pool.getPoolData().primaryAccountId
  return activeId ? pool.getAccount(activeId) : undefined
}

const quotaScopeAccounts = (pool: ModelResolutionDeps['pool'], accounts: readonly ManagedAccount[], activeAcc: ManagedAccount | undefined, poolWide: boolean): readonly ManagedAccount[] =>
  !pool ? [] : poolWide ? accounts : activeAcc ? [activeAcc] : accounts.slice(0, 1)

function quotaCatalogForAccounts(accounts: readonly ManagedAccount[]): CatalogEntry[] {
  const out: CatalogEntry[] = [], seen = new Set<string>()
  for (const acc of accounts) {
    for (const entry of quotaCatalogForAccount(acc)) {
      if (!seen.has(entry.id)) { seen.add(entry.id); out.push(entry) }
    }
  }
  return out
}

export function listAvailableModels(deps: ModelResolutionDeps): readonly LlmModelInfo[] {
  const pool = deps.pool, cfg = deps.getConfig(), activeAcc = activeAccount(deps)
  const accounts = pool ? pool.getAccounts().filter((a) => a.enabled) : []
  let models: readonly CatalogEntry[]
  if (activeAcc && pool && !cfg.poolWideCatalog) {
    models = deps.catalog.getModelsForAccount(activeAcc, pool)
    if (!deps.catalog.hasAccountCatalog(activeAcc.id)) void deps.catalog.ensureAccountCatalog(activeAcc.id).catch(() => undefined)
  } else {
    models = deps.catalog.getUnion(accounts, pool)
  }
  const { entries, dropped } = sanitizeCatalogEntries(models)
  if (dropped.length > 0) {
    deps.warnOnce('catalog-dupes', `model catalog contained duplicate ids [${dropped.join(', ')}] — kept first occurrence so DSH does not drop the whole provider group (INVALID_CATALOG)`)
  }
  const merged = mergeCatalogWithQuotaModels(entries, quotaCatalogForAccounts(quotaScopeAccounts(pool, accounts, activeAcc, cfg.poolWideCatalog)))
  const selected = cfg.selectedModels.map((s) => s.trim()).filter(Boolean)
  const hidden = new Set(cfg.hiddenModels.map((s) => s.trim()))
  return merged
    .filter((m) => (cfg.showOrchestration || !isOrchestratorModel(m.id)) && (selected.length === 0 || selected.some((w) => modelMatches(w, m.id))) && !hidden.has(m.id))
    .map((m) => ({ provider: PROVIDER_ID, id: m.id, name: m.name, inputModalities: MODALITIES }))
}

export function resolveModelInfo(deps: ModelResolutionDeps, model: string): LlmResolvedModelInfo {
  const pool = deps.pool, activeAcc = activeAccount(deps), cfg = deps.getConfig()
  const accounts = pool ? pool.getAccounts().filter((a) => a.enabled) : []
  const cleanId = (typeof model === 'string' ? model.trim() : '') || cfg.defaultModel
  const entry = deps.catalog.getUnion(accounts, pool).find((m) => m.id === cleanId)
    ?? deps.catalog.getAllKnownModels(accounts).find((m) => m.id === cleanId)
    ?? findEntry(deps.catalog.get(activeAcc?.id), cleanId)
    ?? findEntry(deps.catalog.get(), cleanId)
    ?? quotaCatalogForAccounts(quotaScopeAccounts(pool, accounts, activeAcc, cfg.poolWideCatalog)).find((m) => m.id === cleanId)
  const name = (typeof entry?.name === 'string' && entry.name.trim()) ? entry.name.trim() : cleanId
  const configuredWindow = typeof cfg.contextWindowDefault === 'number' && cfg.contextWindowDefault > 0 ? cfg.contextWindowDefault : 200_000
  const contextWindow = configuredWindow === SHIPPED_DEFAULT_CONTEXT_WINDOW ? (learnedContextWindow(cleanId) ?? configuredWindow) : configuredWindow
  const resolved: LlmResolvedModelInfo = {
    provider: PROVIDER_ID, id: cleanId, name, inputModalities: MODALITIES, context: { contextWindow },
    defaultMaxTokens: typeof cfg.maxTokensDefault === 'number' && cfg.maxTokensDefault > 0 ? cfg.maxTokensDefault : 8192,
  }
  if (!deps.isEffortUnsupported(cleanId) && entry && Array.isArray(entry.efforts) && entry.efforts.length > 0) {
    const cleanEfforts = normalizeEfforts(entry.efforts)
    if (cleanEfforts.length > 0) {
      const def = defaultEffortFor({ ...entry, efforts: cleanEfforts }, cfg)
      const validDef = def && cleanEfforts.includes(def) ? def : cleanEfforts[0]
      resolved.reasoning = {
        efforts: cleanEfforts.map((e) => ({ id: e as never, name: effortLabel(e) })),
        ...(validDef ? { defaultEffort: validDef as never } : {}),
      }
    }
  }
  return resolved
}
