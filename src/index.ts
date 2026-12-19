import type { Context } from '@deepseek-ai/cordis'
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stateDir } from './common/config.ts'
import { AUTH_FAST_REVERIFY_MS } from './common/pool-types.ts'
import { PROVIDER_ID } from './common/types.ts'
import { defineAgyAskTool } from './host/ask-tool.ts'
import { runBootHygiene } from './host/boot-hygiene.ts'
import { scheduleBootMaintenance } from './host/boot-maintenance.ts'
import { observeBridgeAssemblies } from './host/bridge-steps.ts'
import { createLocalizedCommandsController } from './host/command-registration.ts'
import { agyCommandDefinition, buildAgyCommandDeps } from './host/commands.ts'
import type { GoalServiceLike } from './host/commands/shared.ts'
import { defineAgyImageTool } from './host/image-tool.ts'
import {
  mcpRegistryTargets, pruneBridgeRegistryTargets, registerBridgeMcpConfig, sanitizeShimPath,
  startMcpBridge, syncStandaloneSchemaDoctor, teardownBridgeState, type ToolsServiceLike,
} from './host/mcp-bridge.ts'
import { sweepDir } from './host/media.ts'
import { sweepMediaCache } from './host/media-transcode.ts'
import { defineAgyMirrorTool, MIRROR_TOOL_NAME } from './host/mirror-tool.ts'
import { closeProxyAgents } from './host/net.ts'
import { setRuntimeAgyVersion } from './host/oauth.ts'
import { createHostServices } from './host/services.ts'
import { registerDshGoNative } from './host/dsh-go-native.ts'
import { agyNotInstalledMessage } from './provider/call-context.ts'
import { compareVersions, MIN_AGY_VERSION } from './runtime/agy/bin.ts'
import { isolatedHomeEnv } from './runtime/agy/env.ts'
import { stopAgyReaper } from './runtime/agy/reaper.ts'
import { registerRoutes, type WebServerLike } from './transport/http/router.ts'

export const name = 'dsh-agy-link'
export const inject = ['llm', 'commands']

type ToolSvcRef = { current: { register: (t: unknown) => unknown; get?: (name: string, scope?: unknown) => unknown } | null }
type DisposeRef = { current: null | (() => void) }

function syncTool(toolsRef: ToolSvcRef, ref: DisposeRef, want: boolean, create: () => unknown, onRegistered?: () => void): void {
  if (want && ref.current === null && toolsRef.current) {
    const reg = toolsRef.current.register(create()) as unknown as () => void
    ref.current = typeof reg === 'function' ? reg : null
    if (ref.current !== null) onRegistered?.()
  } else if (!want && ref.current !== null) { ref.current(); ref.current = null }
}

export function apply(ctx: Context, entryConfig: Record<string, unknown> = {}): void {
  const services = createHostServices(ctx, entryConfig)
  const {
    getConfig, log, bin, version, pool, quota, warmup, catalog, auth, poolAuth, runs, adapter, acpPool,
    imageService, translation, btw, setOverride, notifyPicker, readEffortUnsupported, rememberEffortUnsupported,
    sessionsSvc, sessionAuto, mediaDir, bridgeState, webServerPort,
  } = services

  observeBridgeAssemblies(ctx, services.bridgeSteps, () => bridgeState.bridge !== null)
  runBootHygiene(services)
  const stopBootMaintenance = scheduleBootMaintenance({
    accounts: () => services.pool.getAccounts(), sweepStaging: () => services.pool.sweepStaleStaging(),
    sweepLogs: () => services.pool.sweepOldLogs(getConfig().logRetentionDays),
    ...(getConfig().syncAccountCustomizations ? { syncEcosystem: () => services.ecosystem?.syncAllAsync() } : {}),
    log, reapOrphans: getConfig().reapOrphanMcp,
  })
  ctx.effect(() => () => stopBootMaintenance())

  let versionProbePromise: Promise<void> | null = null
  let bootProbeTimer: ReturnType<typeof setTimeout> | null = null
  let bootProbeAttempts = 0, bootProbeStopped = false

  const runBootProbe = async (): Promise<void> => {
    if (!getConfig().enabled) { services.status.dormantReason = 'disabled by config'; log('dormant: disabled by config'); return }
    if (!bin()) { services.status.dormantReason = agyNotInstalledMessage(getConfig()); log('dormant: agy binary not found'); return }
    versionProbePromise = (async () => {
      try {
        services.status.version = await services.resolveVersion()
        setRuntimeAgyVersion(services.status.version); catalog.syncAgyVersion(services.status.version)
        if (services.status.version && compareVersions(services.status.version, MIN_AGY_VERSION) < 0) {
          services.status.dormantReason = `agy ${services.status.version} is older than ${MIN_AGY_VERSION} — run: agy update`
          log('dormant: ' + services.status.dormantReason); return
        }
        services.status.dormantReason = null; log('agy detected: ' + (services.status.version ?? 'unknown version'))
      } catch { log('version probe failed — continuing with fallback catalog') }
    })()
    await versionProbePromise
    if (services.status.dormantReason !== null) return
    const poolData = services.pool.getPoolData()
    await catalog.refreshIfNeeded(services.pool.getActiveAccountId('google') ?? poolData.lastActiveAccountId ?? poolData.primaryAccountId).catch(() => undefined)
    notifyPicker()
    if (getConfig().poolWideCatalog) void catalog.warmAccounts(services.pool.getAccounts()).catch(() => undefined)
  }

  const scheduleBootProbe = (delayMs: number): void => {
    if (bootProbeStopped) return
    bootProbeTimer = setTimeout(() => {
      if (bootProbeAttempts < 30 && services.adapter.activeRunCount() > 0) { bootProbeAttempts++; scheduleBootProbe(20_000); return }
      void runBootProbe()
    }, delayMs)
    bootProbeTimer.unref?.()
  }
  scheduleBootProbe(4_000)
  const catalogPollTimer = setInterval(() => void catalog.refreshIfNeeded(services.pool.getActiveAccountId('google')).catch(() => undefined), 30 * 60_000)
  catalogPollTimer.unref?.()
  ctx.effect(() => () => { bootProbeStopped = true; if (bootProbeTimer) clearTimeout(bootProbeTimer); clearInterval(catalogPollTimer); stopAgyReaper() })

  let adapterHandle: { replace?: (providers: string[]) => void; dispose?: () => void } | null = null
  const syncAdapter = (): void => {
    if (getConfig().enabled) {
      if (adapterHandle === null) {
        try { adapterHandle = (ctx.llm.registerAdapter([PROVIDER_ID], adapter) as unknown as typeof adapterHandle) ?? {}; log('registered provider route: ' + PROVIDER_ID) }
        catch (e) { log('adapter registration failed: ' + String(e)) }
      } else adapterHandle.replace?.([PROVIDER_ID])
    } else if (adapterHandle !== null) {
      if (typeof adapterHandle.replace === 'function') adapterHandle.replace([])
      else { adapterHandle.dispose?.(); adapterHandle = null }
    }
  }
  syncAdapter()

  const resolveAgentsSvc = (): { get(id: unknown): unknown } | undefined =>
    (ctx.get('agents') as { get(id: unknown): unknown } | undefined) ?? (ctx as unknown as { agents?: { get(id: unknown): unknown } }).agents
  const agyDeps = buildAgyCommandDeps({
    services, agents: resolveAgentsSvc,
    goals: () => (ctx.get('goals') as GoalServiceLike | undefined) ?? (ctx as unknown as { goals?: GoalServiceLike }).goals,
  })
  ctx.commands.register(agyCommandDefinition(agyDeps))
  const localizedCommands = createLocalizedCommandsController({
    commands: ctx.commands, getConfig, agyDeps: () => agyDeps,
    armForcedPlan: services.armForcedPlan, clearForcedPlan: services.clearForcedPlan,
    planMode: () => ctx.get('planMode' as never) as { enter?: (agent: unknown) => unknown } | undefined,
    btw: () => btw, isWebActive: () => webServerPort.current !== undefined, translation: () => translation, setOverride,
    sessionAuto: { get: (id) => sessionAuto.get(id), set: (id, v) => { if (v === undefined) sessionAuto.delete(id); else sessionAuto.set(id, v) } },
    sessions: () => sessionsSvc(),
  })
  localizedCommands.sync()

  ctx.effect(() => {
    const unlisten = ctx.on('session/event', (subject: unknown, event: unknown) => {
      try {
        const ev = event as { type?: string; data?: { turn?: unknown; reason?: { kind?: string } } } | null
        if (ev?.type !== 'turn/end' || ev.data?.reason?.kind !== 'completed' || typeof ev.data.turn !== 'number') return
        const sid = (subject as { id?: unknown } | null)?.id
        if (sid !== undefined && sid !== null && String(sid) !== '') void translation.autoTranslateTurn(String(sid), ev.data.turn).catch(() => undefined)
      } catch {}
    }, { global: true })
    return () => { if (typeof unlisten === 'function') unlisten() }
  })

  let pluginDisposing = false, bridgeDisposed = false, bridgeStarting = false
  const toolsSvcRef: ToolSvcRef = { current: null }
  const askToolDispose: DisposeRef = { current: null }, imageToolDispose: DisposeRef = { current: null }
  const mirrorToolDispose: DisposeRef = { current: null }, preExecuteDispose: DisposeRef = { current: null }

  services.setMirrorToolCheck((sessionId?: string): boolean => {
    if (pluginDisposing || mirrorToolDispose.current === null || toolsSvcRef.current === null) return false
    if (typeof toolsSvcRef.current.get !== 'function') return true
    try { return toolsSvcRef.current.get(MIRROR_TOOL_NAME, sessionId ? resolveAgentsSvc()?.get(sessionId) : undefined) !== undefined }
    catch { return true }
  })

  const syncAllTools = (): void => {
    const cfg = getConfig(), hasBin = bin() !== null
    syncTool(toolsSvcRef, askToolDispose, cfg.askTool && hasBin, () => defineAgyAskTool({
      cfg: getConfig, bin, pool: () => pool, agyVersion: version, resolveAgyVersion: services.resolveVersion,
      acquire: (sig) => services.semaphore.acquire(sig), log, catalog: () => catalog.get(),
      effortUnsupported: () => readEffortUnsupported(), onEffortUnsupported: (m) => rememberEffortUnsupported(m),
    }))
    syncTool(toolsSvcRef, imageToolDispose, cfg.enabled && cfg.imageTool && hasBin, () => defineAgyImageTool({ imageService: () => imageService, log }))
    syncTool(toolsSvcRef, mirrorToolDispose, cfg.enabled && hasBin, () => defineAgyMirrorTool({ runs }), () => log('agy_tool mirror registered with the tools service'))
  }

  ctx.inject(['tools'], (sub) => {
    toolsSvcRef.current = sub.get('tools') as ToolSvcRef['current']
    syncAllTools()
    const unlisten = sub.on('tools/pre-execute', async (exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision> =>
      (exec.name === 'agy_tool' ? { kind: 'allow' } : next()), { prepend: true, global: true })
    preExecuteDispose.current = typeof unlisten === 'function' ? unlisten : null
    return () => {
      for (const ref of [preExecuteDispose, askToolDispose, imageToolDispose, mirrorToolDispose]) { ref.current?.(); ref.current = null }
      toolsSvcRef.current = null
    }
  })

  const registryTargets = (cfg: ReturnType<typeof getConfig>): string[] =>
    mcpRegistryTargets(cfg, pool.getAccounts().flatMap((acc) => (acc.dir ? [acc.dir] : [])), isolatedHomeEnv, process.cwd())

  const syncMcpBridge = (): void => {
    const cfg = getConfig(), targets = cfg.enabled ? registryTargets(cfg) : []
    pruneBridgeRegistryTargets(targets, log)
    const want = cfg.mcpBridge && cfg.enabled
    const bridgeScript = fileURLToPath(new URL('./bridge.mjs', import.meta.url))
    const applyStandaloneDoctor = () => {
      const cur = getConfig(), curWant = cur.mcpBridge && cur.enabled
      syncStandaloneSchemaDoctor(bridgeState, !curWant && cur.enabled ? registryTargets(cur) : [], {
        enabled: cur.enabled && cur.mcpSchemaDoctor && !curWant, shimScript: sanitizeShimPath(bridgeScript),
        nodeBin: process.execPath, isElectron: process.versions.electron !== undefined, log,
      })
    }
    if (!want && bridgeState.bridge !== null) void teardownBridgeState(bridgeState).then(() => { if (!bridgeDisposed) applyStandaloneDoctor() })
    else applyStandaloneDoctor()
    if (want && bridgeState.bridge === null && !bridgeStarting) {
      bridgeStarting = true
      void (async () => {
        try {
          const toolsSvc = ctx.get('tools') as ToolsServiceLike | undefined
          const bridge = await startMcpBridge({
            bridgeScript, tools: () => ctx.get('tools') as ToolsServiceLike | undefined,
            allowlist: () => getConfig().mcpToolAllowlist, scope: () => getConfig().mcpBridgeScope,
            alwaysLoadMaxBytes: () => getConfig().mcpAlwaysLoadMaxBytes, resolveStep: (t) => services.bridgeSteps.resolve(t), log,
          })
          const cur = getConfig()
          if (bridgeDisposed || !cur.enabled || !cur.mcpBridge) { await bridge.close(); return }
          bridgeState.bridge = bridge
          const uniqueTargets = registryTargets(cur)
          for (const file of uniqueTargets) registerBridgeMcpConfig(bridgeState, file, cur.mcpSchemaDoctor)
          log(`mcp bridge ready at ${bridge.url} (registries: ${uniqueTargets.join(', ')})${toolsSvc ? '' : ' (tools service not yet available)'}`)
        } catch (e) { await teardownBridgeState(bridgeState); log('mcp bridge failed to start: ' + String(e)) }
        finally { bridgeStarting = false }
      })()
    } else if (want && bridgeState.bridge !== null) {
      for (const file of targets) registerBridgeMcpConfig(bridgeState, file, cfg.mcpSchemaDoctor)
    }
  }
  syncMcpBridge()

  services.onConfigWritten = (key) => {
    if (key === 'commandLocale') localizedCommands.sync()
    syncAdapter(); syncAllTools(); syncMcpBridge(); bridgeState.bridge?.noteToolsChanged()
  }

  services.hostDir = fileURLToPath(new URL('.', import.meta.url))
  registerDshGoNative(ctx, services)
  ctx.inject(['webServer'], (sub) => {
    const webServer = sub.get('webServer') as WebServerLike | undefined
    if (!webServer) return
    webServerPort.current = webServer.port
    return registerRoutes(webServer, services)
  })

  ctx.effect(() => {
    const mediaTimer = setInterval(() => {
      void sweepDir(mediaDir(), getConfig().mediaTtlMs).catch(() => undefined)
      void sweepMediaCache(join(stateDir(), 'media-cache')).catch(() => undefined)
    }, Math.max(60_000, Math.min(getConfig().mediaTtlMs, 3_600_000)))
    mediaTimer.unref?.()
    if (!getConfig().enabled) return () => clearInterval(mediaTimer)
    const refreshQuota = (): void => {
      if (!getConfig().enabled) return
      void (async () => {
        if (versionProbePromise) await versionProbePromise.catch(() => undefined)
        const snapArgon = () => pool.getAccounts().map((a) => Boolean(a.quotas?.argon)).join(',')
        const prev = snapArgon()
        await quota.refreshAllQuotas()
        if (prev !== snapArgon()) notifyPicker()
      })().catch(() => undefined)
    }
    let runningReverify = false, runningWarmup = false
    const bootQuota = setTimeout(refreshQuota, 5_000)
    const quotaTimer = setInterval(refreshQuota, Math.max(60_000, getConfig().quotaPollIntervalMs))
    const reverifyTimer = setInterval(() => {
      if (runningReverify || !getConfig().enabled) return
      runningReverify = true
      void quota.reverifyFlaggedAccounts().catch(() => undefined).finally(() => { runningReverify = false })
    }, AUTH_FAST_REVERIFY_MS)
    const warmupTimer = setInterval(() => {
      const cfg = getConfig()
      if (runningWarmup || !cfg.enabled || !cfg.autoWarmup) return
      runningWarmup = true
      void warmup.runScheduledWarmup().catch(() => undefined).finally(() => { runningWarmup = false })
    }, 300_000)
    for (const t of [bootQuota, quotaTimer, reverifyTimer, warmupTimer]) t.unref?.()
    return () => { clearInterval(mediaTimer); clearTimeout(bootQuota); clearInterval(quotaTimer); clearInterval(reverifyTimer); clearInterval(warmupTimer) }
  })

  ctx.effect(() => () => {
    pluginDisposing = true; bridgeDisposed = true
    services.backgroundWakeup.dispose(); services.quotaRefresher?.dispose(); services.translationWorkers?.dispose(); services.btw.dispose()
    acpPool.dispose(); auth.dispose(); void poolAuth.cancel()
    askToolDispose.current?.(); imageToolDispose.current?.(); mirrorToolDispose.current?.()
    void teardownBridgeState(bridgeState); void closeProxyAgents()
  })
}
