import { existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { stateDir } from '../../../common/config.ts'
import { isOrchestratorModel } from '../../../common/orchestrator.ts'
import type { ManagedAccount } from '../../../common/pool-types.ts'
import { maskPoolProxyCredentials } from '../../../common/proxy-validate.ts'
import { mergeCatalogWithQuotaModels, quotaCatalogForAccount } from '../../../domain/models/quota-catalog.ts'
import { snapshotSubagents } from '../../../features/subagent/live.ts'
import { cacheMetrics } from '../../../host/cache-metrics.ts'
import { redactLine } from '../../../host/diagnostics.ts'
import { sanitizeCatalogEntries } from '../../../host/models.ts'
import type { HostServices } from '../../../host/services.ts'
import { runRoute, sendJsonWithEtag, type RawRes, type RouteRegistrar } from '../respond.ts'

function selectableModels(
  supported: Parameters<typeof sanitizeCatalogEntries>[0],
  quotaScope: readonly ManagedAccount[],
) {
  const quota = quotaScope.flatMap((acc) => quotaCatalogForAccount(acc))
  return sanitizeCatalogEntries(mergeCatalogWithQuotaModels(sanitizeCatalogEntries(supported).entries, quota)).entries
}

function collectAccountModels(catalog: HostServices['catalog'], accounts: readonly { id: string }[]) {
  const out: Record<string, Array<{ id: string; name: string; efforts: string[] }>> = {}
  if (typeof catalog.getAccountCatalog !== 'function') return out
  for (const acc of accounts) {
    const accCat = catalog.getAccountCatalog(acc.id)
    if (accCat && accCat.source === 'discovered' && accCat.models.length > 0) out[acc.id] = sanitizeCatalogEntries(accCat.models).entries
  }
  return out
}

function handleStatus(services: HostServices, req: unknown, res: unknown): void {
  const { getConfig, bin, store, pool, quota, warmup, catalog, auth, poolAuth, adapter, acpPool, backgroundWakeup, translation, lastRun } = services
  const { version, dormantReason } = services.status
  runRoute(res, async () => {
    const cfg = getConfig()
    const intentFile = join(stateDir(), 'open-console.intent')
    let openConsoleIntent = false
    if (existsSync(intentFile)) {
      try { unlinkSync(intentFile); openConsoleIntent = true } catch { /* ignore */ }
    }
    const cat = catalog.get()
    const poolData = pool?.getPoolData ? pool.getPoolData(cfg.proxyUrl?.trim() || undefined) : undefined
    const activeId = typeof pool?.getActiveAccountId === 'function'
      ? pool.getActiveAccountId('google') : (poolData?.lastActiveAccountId ?? poolData?.primaryAccountId)
    const activeAcc = activeId && typeof pool?.getAccount === 'function' ? pool.getAccount(activeId) : undefined
    const allAccounts = typeof pool?.getAccounts === 'function' ? pool.getAccounts() : []
    const supported = cfg.poolWideCatalog || !activeAcc || !pool || typeof catalog.getModelsForAccount !== 'function'
      ? (typeof catalog.getUnion === 'function' ? catalog.getUnion(allAccounts, pool)
        : typeof catalog.getAllKnownModels === 'function' ? catalog.getAllKnownModels(allAccounts) : (cat.models ?? []))
      : catalog.getModelsForAccount(activeAcc, pool)
    const quotaScope = cfg.poolWideCatalog ? allAccounts : (activeAcc ? [activeAcc] : allAccounts.slice(0, 1))
    const rawModels = selectableModels(supported, quotaScope)
    const catalogModels = cfg.showOrchestration ? rawModels : rawModels.filter((m) => !isOrchestratorModel(m.id))
    const activeCat = !cfg.poolWideCatalog && activeAcc && typeof catalog.getAccountCatalog === 'function'
      ? (catalog.getAccountCatalog(activeAcc.id) ?? cat) : cat
    const rawAcp = typeof acpPool?.status === 'function' ? acpPool.status() : null
    const acpStatus = rawAcp && typeof rawAcp === 'object' && 'availableCommands' in rawAcp
      ? (({ availableCommands: _omit, ...rest }) => rest)(rawAcp as Record<string, unknown>) : rawAcp
    sendJsonWithEtag(req, res as RawRes, 200, {
      plugin: 'dsh-agy-link', bin: bin(), version, dormantReason, ...(openConsoleIntent ? { openConsoleIntent: true } : {}),
      enabled: cfg.enabled, permissionMode: cfg.permissionMode, sandbox: cfg.sandbox, agent: cfg.agent,
      agySettings: cfg.agySettings ? redactLine(cfg.agySettings) : cfg.agySettings,
      transport: cfg.transport, acpStatus, backgroundWakeup: cfg.backgroundWakeup,
      mcpBridge: cfg.mcpBridge, mcpBridgeScope: cfg.mcpBridgeScope, mcpSchemaDoctor: cfg.mcpSchemaDoctor !== false,
      bridgeDiagnostic: adapter.bridgeDiagnostic ?? null,
      backgroundWakeupTtlMinutes: cfg.backgroundWakeupTtlMinutes,
      backgroundWakeupMaxPerSession: cfg.backgroundWakeupMaxPerSession,
      backgroundWakeState: typeof backgroundWakeup?.status === 'function' ? backgroundWakeup.status() : null,
      imageTool: cfg.imageTool, syncAccountCustomizations: cfg.syncAccountCustomizations,
      workspaceRoot: cfg.workspaceRoot, addDirs: Array.isArray(cfg.addDirs) ? cfg.addDirs : [],
      defaultModel: cfg.defaultModel, defaultEffort: cfg.defaultEffort,
      orchestratorPlannerModel: cfg.orchestratorPlannerModel, orchestratorPlannerEffort: cfg.orchestratorPlannerEffort,
      orchestratorExecutorModel: cfg.orchestratorExecutorModel, orchestratorExecutorEffort: cfg.orchestratorExecutorEffort,
      askTool: cfg.askTool, auth: auth.status(), poolAuth: poolAuth.status(),
      pool: poolData ? maskPoolProxyCredentials(poolData) : undefined,
      quotaRefreshing: typeof quota?.refreshingAccounts === 'function' ? quota.refreshingAccounts() : [],
      quotaRefreshAll: typeof quota?.isRefreshingAll === 'function' ? quota.isRefreshingAll() : false,
      warmupState: typeof warmup?.status === 'function' ? warmup.status() : null,
      subagents: snapshotSubagents(),
      catalog: { source: activeCat.source, count: typeof catalog.getModelsForAccount === 'function' ? catalogModels.length : activeCat.models.length, lastError: activeCat.lastError ?? cat.lastError ?? null },
      catalogModels, accountModels: collectAccountModels(catalog, poolData?.accounts ?? []),
      hiddenModels: cfg.hiddenModels, selectedModels: cfg.selectedModels,
      autoWarmup: cfg.autoWarmup, warmupModels: cfg.warmupModels, warmupWindows: cfg.warmupWindows, warmupMaxProbesPerRun: cfg.warmupMaxProbesPerRun,
      autoTranslate: cfg.autoTranslate, translateDisplay: cfg.translateDisplay, translateModel: cfg.translateModel, translateEffort: cfg.translateEffort, translateTargetLanguage: cfg.translateTargetLanguage,
      showHeaderBadge: cfg.showHeaderBadge, showTranslateAction: cfg.showTranslateAction, showOrchestration: cfg.showOrchestration,
      nativeSubagents: cfg.nativeSubagents, builtInMediaPreviewOnly: cfg.builtInMediaPreviewOnly, poolWideCatalog: cfg.poolWideCatalog,
      btwEnabled: cfg.btwEnabled, btwInline: Boolean(cfg.btwInline), slashCommandsEnabled: cfg.slashCommandsEnabled, tslEnabled: cfg.tslEnabled,
      commandLocale: cfg.commandLocale ?? 'auto',
      imageModel: cfg.imageModel, imageEffort: cfg.imageEffort, imageOutputDir: cfg.imageOutputDir,
      btwModel: cfg.btwModel, btwEffort: cfg.btwEffort,
      translateState: { pending: translation.pendingFor(), stats: translation.stats() },
      bindings: Object.keys(store.all()).length, effortUnsupported: adapter.effortUnsupportedModels(),
      cacheStats: cacheMetrics.snapshot(), lastRun,
    })
  })
}

export function register(reg: RouteRegistrar, services: HostServices): void {
  reg({ kind: 'exact', path: '/plugins/agy-link/status', handler: (req, res) => handleStatus(services, req, res) })
}
