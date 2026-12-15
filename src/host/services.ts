import type { Context } from '@deepseek-ai/cordis'
import { join } from 'node:path'
import { writeFileAtomicSync } from '../common/atomic-write.ts'
import { dshHome, overridesPath, readOverrides, resolveConfig, stateDir } from '../common/config.ts'
import { PROVIDER_ID, type PluginConfig } from '../common/types.ts'
import type { ManagedAccount } from '../common/pool-types.ts'
import { BridgeSteps, enterHostStep } from './bridge-steps.ts'
import { AgyAdapter } from './adapter.ts'
import { AuthHelper } from './auth.ts'
import { TranslationService, TRANSLATION_RECORD_TYPE, type TranslationRecord } from './translate.ts'
import { TranslationWorkerPool } from '../features/translation/worker.ts'
import { ModelCatalog } from './models.ts'
import { RunRegistry } from './run-registry.ts'
import { resolveAgyBin, probeProcess, isolatedHomeEnv, parseVersion } from './runner.ts'
import { supportsSshIsolation } from '../runtime/agy/env.ts'
import { setRuntimeAgyVersion } from './oauth.ts'
import { SessionStore } from './sessions.ts'
import { AccountPoolManager } from './pool.ts'
import { AccountQuotaRefresher } from '../features/quota/freshness.ts'
import { PoolAuthFlow } from './pool-auth.ts'
import { QuotaService } from './quota.ts'
import { createEffortUnsupportedStore } from './effort-unsupported-store.ts'
import { WarmupService } from './warmup.ts'
import { detectSystemProxy } from './wincred.ts'
import { buildAgyEnv } from '../runtime/net/account-env.ts'
import { StreamJsonParser } from './parser.ts'
import { defaultMediaDir } from './media.ts'
import { ImageService, runViaAdapter } from './image.ts'
import { EcosystemService } from '../features/ecosystem/index.ts'
import { AcpSessionPool, runAcpAttempt } from '../features/acp/index.ts'
import { createPoolQuotaHooks } from '../provider/quota-failover.ts'
import { PREFERRED_IMAGE_QUOTA_MODEL } from '../common/model-lineup.ts'
import { BackgroundWakeWatcher, type AgentLike } from '../features/background/watcher.ts'
import { agyMcpConfigPath, acpMcpServer, mcpServerKey, registerBridgeMcpConfig, type BridgeRegistryState } from './mcp-bridge.ts'
import { readAccountCredential } from './credential-backup.ts'
import { ownsNativeSubagentApproval } from './acp-mcp-approval.ts'
import { acquireCredentialSlot, prepareAccountTokenForSpawn, readPrimaryCredential, recoverPrimaryCredential, reinstallCredential } from './credential-slot.ts'
import { buildCliQuotaDeps } from './quota-cli-deps.ts'
import { createCachedConfigResolver } from './config-cache.ts'
import { ACP_REPORT_RECORD_TYPE, createSessionRecords } from './session-records.ts'
import {
  Semaphore, collectSessionCwds, createBtwServiceForHost, createForcedPlanGuard, findSessionLogFile,
  readSessionImage, requestDshApproval, resolveSessionGoal, resolveSessionPendingModel, resolveSessionPlanMode,
  runTranslationStream, syncSessionModelSelection,
} from './service-helpers.ts'

const safeCtxGet = <T>(ctx: Context, name: string): T | undefined => { try { return ctx.get(name as never) as T | undefined } catch { return undefined } }

export function createHostServices(ctx: Context, entryConfig: Record<string, unknown> = {}) {
  const tag = '[dsh-agy-link] '
  const log = (msg: string, level: 'info' | 'warn' = 'info') => {
    const logger = (ctx as unknown as { logger?: Partial<Record<'info' | 'warn', (m: string) => void>> }).logger
    if (level === 'warn' && logger?.warn) logger.warn(tag + msg)
    else logger?.info?.(tag + (level === 'warn' ? 'WARNING: ' : '') + msg)
  }
  let binCache: string | null | undefined = undefined, versionCache: string | null = null, dormantReason: string | null = null
  let lastRun: { processOk: boolean; processCode: string; toolErrors: readonly string[]; durationMs: number; model: string; tokenSpeed: { lastTps: number | null; avgTps: number | null; outputTokens: number; measuredSteps: number; generatingMs: number } } | null = null
  let lastParser = new StreamJsonParser(), versionProbe: Promise<string | null> | null = null
  const getConfig = createCachedConfigResolver((): PluginConfig => resolveConfig(entryConfig))
  const notifyPicker = (): void => {
    try { (ctx.emit as (e: string, ...a: unknown[]) => void)('llm/models-updated', PROVIDER_ID) } catch {}
    try { ctx.emit('llm/adapters-updated') } catch {}
  }
  const bin = (): string | null => (binCache === undefined || binCache === null ? (binCache = resolveAgyBin(getConfig())) : binCache)
  const version = () => versionCache
  const status = {
    get version() { return versionCache }, set version(v: string | null) { versionCache = v },
    get dormantReason() { return dormantReason }, set dormantReason(v: string | null) { dormantReason = v },
  }
  const resolveVersion = (): Promise<string | null> => {
    if (versionCache !== null) return Promise.resolve(versionCache)
    const b = bin()
    if (!b) return Promise.resolve(null)
    return (versionProbe ??= probeProcess(b, ['--version'], 10_000, undefined, undefined, getConfig().suppressAgyAutoUpdate).then((v) => {
      const p = parseVersion(v.stdout); versionCache = p
      if (p) { status.version = p; setRuntimeAgyVersion(p) }
      return p
    }).finally(() => { versionProbe = null }))
  }
  const store = new SessionStore(join(stateDir(), 'sessions.json')), pool = new AccountPoolManager()
  for (const a of pool.getAccounts()) if (a.dir && !a.systemHome) readAccountCredential(join(a.dir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), log)
  const globalProxy = () => getConfig().proxyUrl || detectSystemProxy() || ''
  const quota = new QuotaService(pool, globalProxy, version, {
    ...buildCliQuotaDeps({ bin, viaCli: () => getConfig().quotaViaCli, preemptAutoUpdate: () => getConfig().suppressAgyAutoUpdate, poolDir: () => pool.dir, respectExternalSignIn: () => getConfig().respectExternalSignIn, log }),
    respectExternalSignIn: () => getConfig().respectExternalSignIn,
  })
  let adapter!: AgyAdapter
  let adapterRef: AgyAdapter | null = null, catalogRef: ModelCatalog | null = null
  const quotaRefresher = new AccountQuotaRefresher(async (id) => { const a = pool.getAccount(id); if (a) await quota.refreshAccountQuota(a, false) }, undefined, undefined, { isBusy: () => adapter !== undefined && adapter.activeRunCount() > 0 })
  const semaphore = new Semaphore(() => getConfig().maxConcurrent)
  const getDiscoveryEnv = (account?: ManagedAccount): NodeJS.ProcessEnv => {
    const env = buildAgyEnv({ ...(account === undefined ? {} : { account }), cfg: getConfig(), telemetryFlags: true })
    delete env.GEMINI_API_KEY; delete env.GOOGLE_API_KEY
    return env
  }
  const effortStore = createEffortUnsupportedStore({ stateDir, notifyPicker, log })
  const rememberEffortGuarded = (model: string): void => { if (catalogRef && catalogRef.advertisedEfforts(model).length > 0) return; effortStore.remember(model) }
  const warmup = new WarmupService(pool, quota, globalProxy, version, getConfig, log, undefined, { bin, effortUnsupported: () => effortStore.read(), onEffortUnsupported: rememberEffortGuarded, isBusy: () => (adapterRef?.activeRunCount() ?? 0) > 0 })
  pool.onQuotaUpdated = (acc) => { warmup.observeAccountQuotas(acc) }

  type SessionLike = { id?: string; log?: readonly { type: string; seq?: number; data?: unknown }[]; events?: readonly { type: string; seq?: number; data?: unknown }[]; snapshotEvents?: (from?: unknown, to?: unknown) => readonly { type: string; seq?: number; data?: unknown }[]; ownEvents?: () => readonly { type: string; seq?: number; data?: unknown }[]; append?: (t: string, d: unknown) => { seq?: number } | number; header?: { cwd?: string } }
  type SessionsServiceLike = { get(id: unknown): SessionLike | undefined }
  const sessionsSvc = (): SessionsServiceLike | undefined => (ctx.get('sessions') as SessionsServiceLike | undefined) ?? (ctx as unknown as { sessions?: SessionsServiceLike }).sessions
  const sessionWorkspace = (id: string): string | undefined => (ctx.get('sessions') as { get(id: unknown): { header?: { cwd?: string } } | undefined } | undefined)?.get(id)?.header?.cwd
  const sessionAuto = new Map<string, boolean>()
  const { appendRecordTo, appendPluginRecordTo, appendAcpNotice } = createSessionRecords({ session: (id) => sessionsSvc()?.get(id), log })

  const catalog = new ModelCatalog(
    async (signal, accountId) => {
      const b = bin()
      if (!b) throw new Error('agy binary not found')
      const poolData = pool.getPoolData()
      let candidate: ManagedAccount | undefined
      if (accountId) {
        const t = pool.getAccount(accountId)
        if (!t || !t.enabled || t.authRequired) throw new Error(`account ${accountId} is unavailable for model discovery`)
        candidate = t
      } else {
        const pick = (id?: string) => { const a = id ? pool.getAccount(id) : undefined; return a && a.enabled && !a.authRequired ? a : undefined }
        candidate = pick(pool.getActiveAccountId('google')) ?? pick(poolData.lastActiveAccountId) ?? pick(poolData.primaryAccountId) ?? pool.getAccounts().find((a) => a.enabled && !a.authRequired)
        if (!candidate && pool.getAccounts().length > 0) throw new Error('no enabled account available for model discovery')
      }
      const probeFor = async (acc: ManagedAccount | undefined) => {
        const needsSlot = process.platform === 'win32' && process.env.NODE_TEST_CONTEXT === undefined && Boolean(acc?.dir && !acc.systemHome) && !supportsSshIsolation(version())
        const lease = needsSlot ? await acquireCredentialSlot(acc, pool, { baseDir: pool.dir, proxyUrl: acc?.proxyUrl || globalProxy() || undefined, log, signal, dispatchTimeoutMs: 8_000, parallel: getConfig().parallelSameAccount, respectExternalSignIn: getConfig().respectExternalSignIn }) : undefined
        try { return await probeProcess(b, ['models'], 30_000, signal, getDiscoveryEnv(acc), getConfig().suppressAgyAutoUpdate) }
        finally { lease?.release() }
      }
      let probed = candidate, out = await probeFor(candidate)
      if (!accountId && (out.code !== 0 || out.stdout.includes('Please sign in') || /sign in|auth|not logged in/i.test(out.stderrTail)) && !candidate?.dir) {
        const sec = pool.getAccounts().find((a) => a.enabled && !a.authRequired && a.dir)
        if (sec) { const so = await probeFor(sec); if (so.code === 0 && so.stdout.trim()) { out = so; probed = sec } }
      }
      if (out.code !== 0 && !out.stdout.trim()) throw new Error('agy models failed: ' + (out.stderrTail.trim() ? out.stderrTail.trim().slice(-200) : 'exit ' + String(out.code)))
      return { stdout: out.stdout, stderr: out.stderrTail, ...(probed ? { accountId: probed.id } : {}) }
    },
    getConfig().fallbackModels, getConfig().modelsCacheTtlMs, notifyPicker,
    { cacheFile: join(stateDir(), 'model-catalog.json'), agyVersion: version },
  )
  pool.setCatalog(catalog)
  pool.onAccountSwitch = (newActiveId: string) => {
    if (process.platform === 'win32' && !supportsSshIsolation(version())) acpPool.evictOtherAccounts(newActiveId)
    notifyPicker()
    void catalog.forceRefreshAndNotify(newActiveId).catch(() => undefined)
  }
  pool.onAccountRemoved = (id: string) => { acpPool.evictAccount(id, true) }

  const bridgeSteps = new BridgeSteps(), bridgeState: BridgeRegistryState = { bridge: null, restores: [], log }
  const ecosystem = new EcosystemService({ pool, getConfig, log }), auth = new AuthHelper(bin, () => getConfig().suppressAgyAutoUpdate)
  const poolAuth = new PoolAuthFlow(pool, quota, log, {
    onUpdate: () => { notifyPicker(); const id = pool.getActiveAccountId('google'); if (id) void catalog.forceRefreshAndNotify(id).catch(() => undefined) },
    onAccountReauthenticated: (id) => { acpPool.evictAccount(id) },
    onIsolatedAccountCommitted: (acc) => {
      if (getConfig().syncAccountCustomizations) ecosystem.syncAccount(acc)
      if (bridgeState.bridge !== null && acc.dir) {
        const cfg = getConfig()
        if (cfg.mcpConfigScope === 'global' || cfg.mcpConfigScope === 'both') registerBridgeMcpConfig(bridgeState, agyMcpConfigPath('', isolatedHomeEnv(acc.dir)), cfg.mcpSchemaDoctor)
      }
    },
  })
  const runs = new RunRegistry(), webServerPort: { current?: number } = {}
  let restoringSlot = false
  const restorePrimarySlot = async (trigger: string): Promise<void> => {
    if (restoringSlot || process.platform !== 'win32' || process.env.NODE_TEST_CONTEXT !== undefined) return
    restoringSlot = true
    try {
      const res = await recoverPrimaryCredential(pool, { baseDir: pool.dir, log, respectExternalSignIn: getConfig().respectExternalSignIn, ...(getConfig().proxyUrl?.trim() ? { proxyUrl: getConfig().proxyUrl.trim() } : {}) })
      if (res.reason === 'restored') { acpPool.noteSlotRecovery(); log(`[agy-link] restored the primary credential in the Windows slot (${trigger})`) }
    } catch (e) { log(`credential slot recovery failed (${trigger}): ${String(e)}`) }
    finally { restoringSlot = false }
  }
  const isSessionArchived = (sessionId: string): boolean => {
    try {
      const archived = safeCtxGet<{ archivedSessionIds?: Iterable<string> | { has?: (id: string) => boolean } }>(ctx, 'workspaceRegistry')?.archivedSessionIds
      if (!archived) return false
      if (typeof (archived as { has?: (id: string) => boolean }).has === 'function') return (archived as { has: (id: string) => boolean }).has(sessionId)
      for (const id of archived as Iterable<string>) if (id === sessionId) return true
    } catch {}
    return false
  }
  const acpPool = new AcpSessionPool({
    bin, cfg: getConfig, log, isArchived: isSessionArchived,
    onDrainExpired: (info) => { for (const t of info.targets) appendAcpNotice(t.sessionKey, { kind: 'acp-drain-aborted', text: 'Background tasks on the previous account were stopped because the credential slot switched accounts.' }) },
    onDrainClosed: () => { void restorePrimarySlot('drain-closed') }, onIdle: () => { void restorePrimarySlot('idle') },
  })
  const forcedPlan = createForcedPlanGuard()
  const backgroundWakeup = new BackgroundWakeWatcher({
    getConfig, log, getActiveRun: (id) => adapter.getActiveRun(id), retainAcpSession: (sid, key) => acpPool.retainSession(sid, key),
    hasActiveAcpWork: (id) => acpPool.hasActiveWorkForSession(id), isArchived: isSessionArchived,
    resolveAgent: async (sessionId) => {
      try {
        const live = safeCtxGet<{ get?: (id: unknown) => unknown }>(ctx, 'agents')?.get?.(sessionId) as AgentLike | undefined
        if (live && typeof live.followup === 'function') return live
        const ctrl = safeCtxGet<{ resolveAgent?: (id: string) => Promise<{ agent?: AgentLike } | null | undefined> }>(ctx, 'sessionController')
        if (typeof ctrl?.resolveAgent === 'function') { const res = await ctrl.resolveAgent(sessionId); if (res?.agent && typeof res.agent.followup === 'function') return res.agent }
      } catch (e) { log('background-wakeup resolveAgent error: ' + String(e)) }
      return null
    },
    presentAcpReport: async (id, text) => { const seq = await appendPluginRecordTo(id, ACP_REPORT_RECORD_TYPE, { text, at: Date.now() }); return seq === null ? false : seq },
    hasArmedGoal: (id) => resolveSessionGoal(ctx, id) != null,
  })
  let mirrorToolCheck: ((sessionId?: string) => boolean) | undefined = undefined

  adapter = new AgyAdapter({
    enterBridgeStep: (opts) => (bridgeState.bridge ? enterHostStep(ctx, bridgeSteps, opts, mcpServerKey(bridgeState.bridge.port), () => bridgeState.bridge?.noteToolsChanged()) : undefined),
    bindBridgeRoute: (processRoute, stepRoute) => bridgeState.bridge?.bindProcessRoute?.(processRoute, stepRoute) ?? (() => {}),
    getConfig, catalog, store, pool, bin, acquire: (s) => semaphore.acquire(s), log, runs,
    isMirrorToolAvailable: (id) => (mirrorToolCheck ? mirrorToolCheck(id) : true),
    getMediaBaseUrl: () => (webServerPort.current ? `http://127.0.0.1:${webServerPort.current}/plugins/agy-link/media` : null),
    onAccountUsed: (id) => { quotaRefresher.trigger(id) },
    ensureFreshToken: (acc) => prepareAccountTokenForSpawn({ account: acc, quota, poolDir: pool.dir, log, respectExternalSignIn: getConfig().respectExternalSignIn }),
    refreshQuota: async () => {
      await quota.refreshAllQuotas(false).catch(() => undefined)
      await catalog.forceRefreshAndNotify().catch(() => undefined)
      await catalog.warmAccounts(pool.getAccounts()).catch(() => undefined)
    },
    effortUnsupported: () => effortStore.read(), onEffortUnsupported: rememberEffortGuarded,
    sessionCwd: sessionWorkspace, sessionGoal: (id) => resolveSessionGoal(ctx, id), sessionPlanMode: (id) => resolveSessionPlanMode(ctx, id),
    consumeForcedPlanMode: forcedPlan.consume, sessionPendingModel: (id) => resolveSessionPendingModel(ctx, id),
    syncSessionModel: (id, m, e) => syncSessionModelSelection(ctx, id, m, e),
    onRun: (info) => { lastRun = info }, onParser: (p) => { lastParser = p }, readImage: (ref) => readSessionImage(ctx, dshHome(), ref),
    runAcp: (attemptDeps, attemptInput, slot) => {
      const bridge = bridgeState.bridge, route = attemptInput.bridgeRoute
      const servers = attemptInput.cfg.mcpConfigScope === 'acp' && bridge && route && bridgeSteps.resolve(route) ? [acpMcpServer(bridge, route)] : undefined
      return runAcpAttempt(acpPool, {
        ...attemptDeps, onAcpModels: (ids, accId) => catalog.ingestAcpModels(ids, accId), requestApproval: (req) => requestDshApproval(ctx, req),
        ...(servers && bridge && route ? { hostOwnsMcpApproval: (name: string) => bridgeState.bridge === bridge && ownsNativeSubagentApproval(getConfig(), bridgeSteps.resolve(route), attemptInput.sessionKey, mcpServerKey(bridge.port), name) } : {}),
      }, attemptInput, slot, servers)
    },
    agyVersion: version, resolveAgyVersion: resolveVersion, backgroundObserver: backgroundWakeup, appendAcpNotice,
    noteAcpReport: (k, text, seq) => backgroundWakeup.noteAcpReport(k, text, seq),
    reinstallCredentialSlot: (acc) => {
      const isPrimary = Boolean(acc.systemHome || !acc.dir)
      if (process.platform !== 'win32' || (!isPrimary && supportsSshIsolation(version()))) return false
      const raw = isPrimary ? (readPrimaryCredential(pool.dir)?.raw ?? null) : readAccountCredential(join(acc.dir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), log)
      if (!raw) return false
      const ok = reinstallCredential(raw, { baseDir: pool.dir, log, syncPrimaryDisk: isPrimary, respectExternalSignIn: getConfig().respectExternalSignIn }, acc.alias || acc.id)
      if (ok) acpPool.noteSlotOverwrite()
      return ok
    },
  })
  adapterRef = adapter; catalogRef = catalog

  const translationWorkers = new TranslationWorkerPool({ cfg: getConfig, bin, pool, log, isEffortUnsupported: (m) => effortStore.read().includes(m), rememberEffortUnsupported: rememberEffortGuarded })
  const quotaHooks = createPoolQuotaHooks(pool)
  const translation = new TranslationService({
    cfg: getConfig, catalog: () => catalog.get(), getSession: (id) => sessionsSvc()?.get(id),
    autoEnabled: (id) => sessionAuto.get(id) ?? getConfig().autoTranslate, sessionCwd: sessionWorkspace,
    sessionLogPath: (id) => findSessionLogFile(dshHome(), id), poolQuotaHops: quotaHooks.poolQuotaHops, log,
    run: (req) => runTranslationStream(ctx, getConfig, log, req, translationWorkers),
    appendRecord: (id, rec: TranslationRecord) => appendRecordTo(id, TRANSLATION_RECORD_TYPE, rec, 'persist translation record'),
  })
  const setOverride = (key: string, value: unknown): void => {
    binCache = undefined
    const file = overridesPath(), current = readOverrides(file)
    if (key in current && JSON.stringify(current[key]) === JSON.stringify(value)) return
    current[key] = value
    try { writeFileAtomicSync(file, JSON.stringify(current, null, 2)); getConfig.invalidate() }
    catch (e) { log('failed to persist override: ' + String(e)) }
  }
  const mediaDir = (): string => getConfig().mediaDir || defaultMediaDir(stateDir())
  const activeCwds = (): string[] => collectSessionCwds(sessionsSvc())
  const imageService = new ImageService({
    cfg: getConfig, bin, run: (call) => runViaAdapter(adapter, call), catalog: () => catalog.get(), ...quotaHooks,
    imageQuotaModel: () => catalog.get().models.find((m) => /image/i.test(m.id))?.id ?? PREFERRED_IMAGE_QUOTA_MODEL, log,
  })
  const btw = createBtwServiceForHost({
    cfg: getConfig, bin, pool, catalog, semaphore, log, agyVersion: version, resolveAgyVersion: resolveVersion,
    effortUnsupported: () => effortStore.read(), onEffortUnsupported: rememberEffortGuarded, sessions: sessionsSvc, activeRun: (id) => adapter.activeRun(id),
  })

  return {
    getConfig, log, notifyPicker, bin, version, resolveVersion, status, store, pool, quota, quotaRefresher, warmup, semaphore,
    catalog, auth, poolAuth, runs, adapter, acpPool, backgroundWakeup, ecosystem, imageService, translation, translationWorkers, btw, setOverride,
    armForcedPlan: forcedPlan.arm, clearForcedPlan: forcedPlan.clear, readSessionImage: (ref: import('./media.ts').MediaRefLike) => readSessionImage(ctx, dshHome(), ref),
    readEffortUnsupported: effortStore.read, rememberEffortUnsupported: rememberEffortGuarded, sessionsSvc, sessionAuto,
    get lastRun() { return lastRun }, get lastParser() { return lastParser },
    mediaDir, bridgeState, bridgeSteps, webServerPort, activeCwds,
    connection: () => safeCtxGet<{ requestRejection(req: { readonly headers: Record<string, string | string[] | undefined> }): 401 | 403 | undefined }>(ctx, 'connection'),
    hostDir: '', setMirrorToolCheck: (fn: (sessionId?: string) => boolean): void => { mirrorToolCheck = fn },
    onConfigWritten: (_key: string, _value: unknown): void => undefined,
  }
}

export type HostServices = ReturnType<typeof createHostServices>
