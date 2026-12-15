// AgyAdapter — executes DSH model calls over agy CLI/ACP with session bindings, failover, and streaming.
import { homedir } from 'node:os'
import { LlmAdapter, LlmError, type GenerateOptions, type LlmModelInfo, type LlmProviderInfo, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { diagnoseBridge, type BridgeDiagnostic } from '../common/bridge-tools.ts'
import type { AgyGenerateOptions, BridgeLease } from '../common/protocol.ts'
import { Err, accountsShareSingleEgress, PROVIDER_ID, type PluginConfig } from '../common/types.ts'
import { isAgyLinkNoticeSource } from '../common/agy-link-source.ts'
import type { AgyAdapterDeps } from '../provider/adapter-contract.ts'
import { buildAgyArgs, resolveAttemptOverrides, waitForRunSettle, type AttemptDeps, type AttemptInput } from '../provider/attempt.ts'
import { runAgyAttempt } from '../provider/attempt-outcome.ts'
import { resolveCallContext, effectivePermissionMode } from '../provider/call-context.ts'
import { deliverContext } from '../provider/context-delivery.ts'
import { detectContinuation } from '../provider/continuation.ts'
import { EffortPolicy, resolveAttemptEffort } from '../provider/effort-policy.ts'
import { FailoverBudget } from '../provider/failover-budget.ts'
import { logOnce } from '../provider/log-once.ts'
import { listAvailableModels, resolveModelInfo, type ModelResolutionDeps } from '../provider/model-resolution.ts'
import { buildPromptPlan } from '../provider/prompt.ts'
import { promptBudgetBytes } from '../provider/prompt-budget.ts'
import { INTERRUPTION_NOTICE, hasNewHumanTask, promptIdentity, withInterruptionNotice } from '../provider/prompt-identity.ts'
import { purposePolicy } from '../provider/purpose-policy.ts'
import { providerRetryPolicyFor, streamWithEffortRetry, isRevivableFailure } from '../provider/retry-policy.ts'
import { selectSessionAccountWithWait } from '../provider/session-selection.ts'
import { driveSpan as driveSpanImpl } from '../provider/span.ts'
import { SpawnLimiter } from '../provider/spawn-limiter.ts'
import { plannedWatermarks } from '../provider/system-budget.ts'
import { ActiveRunTracker, type LiveSessionAccount } from './active-runs.ts'
import { withBridgeStep } from './bridge-steps.ts'
import { classifyAskToolContinuation } from './dsh-ask.ts'
import { classifyPlanToolContinuation, isGoalToolContinuation, isPlanMode, resolveGoalContext } from './dsh-goal.ts'
import { resolveBridgeToolSupport } from './host-tools.ts'
import { findEntry, resolveModelSlug } from './models.ts'
import type { RunRecording } from './recording.ts'
import { detectSystemProxy } from './wincred.ts'

export { calcPromptTokens, mergeSentImageIds } from '../provider/finalize.ts'
export { hasNewHumanTask } from '../provider/prompt-identity.ts'
export { STATUS_NOTICE_BLOCK_INDEX, awaitWithNotices } from '../provider/notices.ts'
export { AGY_PROMPT_SAFE_BYTES, AGY_SINGLE_MESSAGE_MAX_BYTES, buildDigest, collectUnsentImageRefs, elideMiddle, isRealUserMessage, isSyntheticHarnessMessage, latestUserMessageAny, latestUserTaskText, utf8Bytes } from '../provider/prompt-text.ts'
export type { AgyAdapterDeps } from '../provider/adapter-contract.ts'
export { parseEffortUnsupported, parseModelNotRecognized } from '../provider/effort-policy.ts'
export { detectContinuation, toolCallIdOf } from '../provider/continuation.ts'

export class AgyAdapter extends LlmAdapter {
  private readonly recentlyCompactedSessions = new Map<string, number>()
  private readonly effortPolicy: EffortPolicy
  private readonly failover = new FailoverBudget()
  bridgeDiagnostic: BridgeDiagnostic | null = null
  private readonly warnedKeys = new Set<string>()
  private readonly activeRuns = new ActiveRunTracker()
  private readonly activeSessionPrompts = new Map<string, { prompt: string; startedAt: number; inFlight: boolean }>()
  private readonly lastAccountSpawnTime = new Map<string, number>()
  private readonly minSpawnIntervalMs = 500
  private readonly spawnLimiter = new SpawnLimiter()
  private readonly cachedModelDeps: ModelResolutionDeps

  constructor(private readonly deps: AgyAdapterDeps) {
    super()
    deps.pool?.setCatalog?.(deps.catalog)
    this.effortPolicy = new EffortPolicy(() => this.deps.effortUnsupported?.(), this.deps.log, this.deps.onEffortUnsupported)
    this.cachedModelDeps = {
      catalog: deps.catalog, pool: deps.pool, getConfig: () => this.deps.getConfig(),
      isEffortUnsupported: (m) => this.isEffortUnsupported(m), warnOnce: (k, msg) => this.warnOnce(k, msg),
    }
  }

  effortUnsupportedModels(): string[] { return this.effortPolicy.unsupportedModels() }
  activeRun(sessionKey: string): RunRecording | undefined { return this.activeRuns.get(sessionKey) }
  getActiveRun(sessionKey: string): RunRecording | undefined { return this.activeRuns.get(sessionKey) }
  activeRunCount(): number { return this.activeRuns.size }
  activeAccountForSession(sessionKey: string): LiveSessionAccount | undefined { return this.activeRuns.activeAccountFor(sessionKey) }
  isEffortUnsupported(model: string): boolean { return this.effortPolicy.isUnsupported(model) }
  learnEffortUnsupported(model: string): void { this.effortPolicy.learn(model) }
  override providerRetryPolicy(_provider: string) { return providerRetryPolicyFor(this.deps.pool) }
  override providerInfo(_provider: string): LlmProviderInfo { return { id: PROVIDER_ID, name: 'Antigravity (agy CLI)' } }
  override async listModels(_provider: string): Promise<readonly LlmModelInfo[]> { return listAvailableModels(this.cachedModelDeps) }
  override async resolveModel(_provider: string, model: string, _signal?: AbortSignal): Promise<LlmResolvedModelInfo> { return resolveModelInfo(this.cachedModelDeps, model) }
  buildArgs(opts: Parameters<typeof buildAgyArgs>[0]): string[] { return buildAgyArgs(opts) }

  private warnOnce(key: string, msg: string): void { logOnce(this.warnedKeys, key, () => this.deps.log?.('WARNING: ' + msg)) }
  private sharesSingleEgress(): boolean {
    const fallback = (this.deps.getConfig().proxyUrl ?? '').trim() || (detectSystemProxy() ?? '')
    return accountsShareSingleEgress(this.deps.pool?.getAccounts() ?? [], fallback)
  }
  private clearInFlightPrompt(sessionKey: string, prompt: string): void {
    if (!sessionKey) return
    const ap = this.activeSessionPrompts.get(sessionKey)
    if (ap && ap.prompt === promptIdentity(prompt)) this.activeSessionPrompts.set(sessionKey, { ...ap, inFlight: false })
  }
  private claimFailover(sessionKey: string, code: string | undefined): boolean {
    return this.failover.claim(sessionKey, code, {
      enabledAccounts: () => (this.deps.pool?.getAccounts() ?? []).filter((a) => a.enabled).length,
      sharesSingleEgress: () => this.sharesSingleEgress(),
    })
  }

  async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<{ model: LlmResolvedModelInfo; stream(options: GenerateOptions): AsyncIterable<StreamChunk> }> {
    if (signal?.aborted) throw signal.reason ?? new LlmError('aborted', 'ABORTED')
    return { model: await this.resolveModel(provider, model, signal), stream: (options) => this.stream({ ...options, signal: options.signal ?? signal }) }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    let effective = options as AgyGenerateOptions
    if (effective.purpose === 'compaction' && effective.sessionId !== undefined && this.deps.sessionPendingModel) {
      const pending = this.deps.sessionPendingModel(String(effective.sessionId))
      if (pending && pending !== effective.model) effective = { ...effective, model: pending }
    }
    yield* streamWithEffortRetry({
      streamAttempt: (opts, suppressEffort) => {
        const cfg = this.deps.getConfig()
        return withBridgeStep(cfg.mcpBridge ? this.deps.enterBridgeStep?.(opts) : undefined, (lease) => this.streamAttempt(opts, cfg, suppressEffort, lease))
      },
      learnEffortUnsupported: (m) => this.learnEffortUnsupported(m),
      catalogAdvertisesEffort: (m) => this.deps.catalog.advertisedEfforts(m).length > 0,
      pool: this.deps.pool, defaultModel: () => this.deps.getConfig().defaultModel,
    }, effective)
  }

  private async *streamAttempt(options: AgyGenerateOptions, cfg: PluginConfig, suppressEffort: boolean, lease?: BridgeLease): AsyncIterable<StreamChunk> {
    const ctx = resolveCallContext({
      options, cfg, bin: this.deps.bin(), warnOnce: (k, m) => this.warnOnce(k, m),
      ...(this.deps.sessionCwd ? { sessionCwd: (id: string) => this.deps.sessionCwd?.(id) } : {}),
    })
    const { bin, isReview, isTitle, isCompaction, isAux, isCustomAux, permissionMode, sessionKey, workspaceRoot, isCodeMode, hasToolSupport } = ctx
    if (!isAux) this.bridgeDiagnostic = diagnoseBridge(cfg, options.tools, (k, msg, level) => logOnce(this.warnedKeys, k, () => this.deps.log?.(msg, level)))
    const policy = purposePolicy(ctx)
    if (!isAux && (isGoalToolContinuation(options.messages) || classifyPlanToolContinuation(options.messages) === 'dismissed' || classifyAskToolContinuation(options.messages) === 'pending')) {
      yield { type: 'finish', reason: { kind: 'stop' } }; return
    }
    const goalContext = !isAux ? resolveGoalContext(options.messages, sessionKey && this.deps.sessionGoal ? this.deps.sessionGoal(sessionKey) : undefined) : null
    const livePlanMode = !isAux && sessionKey && this.deps.sessionPlanMode ? this.deps.sessionPlanMode(sessionKey) : undefined
    const bridgeTools = resolveBridgeToolSupport(options.tools, options.system, { planActive: !isAux && isPlanMode(options.messages, options.system, livePlanMode), aux: isAux })
    const mirrorFlag = policy.mirrorTools && hasToolSupport
    const holdIfLive = (rec: RunRecording): void => { if (!rec.isSettled && !rec.isAbortRequested && !options.signal?.aborted) lease?.hold?.(rec.whenSettled()) }

    const continuation = isAux ? null : detectContinuation(options.messages)
    if (continuation !== null) {
      const rec = this.deps.runs.get(continuation.runId)
      const deadFailure = rec?.isSettled ? rec.failureInfo : null
      const mirrorLive = mirrorFlag && (this.deps.isMirrorToolAvailable?.(sessionKey) ?? true)
      const deadNoResult = !!rec?.isSettled && deadFailure === null && !rec.hasFinishableEventFrom(continuation.eventIndex + 1, mirrorLive)
      const deadRevivable = deadFailure !== null && isRevivableFailure(deadFailure.code)
      if (rec !== undefined && !deadNoResult && !deadRevivable && !(deadFailure !== null && this.claimFailover(sessionKey, deadFailure.code))) {
        lease?.resume()
        yield* driveSpanImpl(this.deps, rec, continuation.eventIndex + 1, mirrorFlag, isCodeMode, goalContext, bridgeTools, options.signal, undefined, false, sessionKey)
        holdIfLive(rec); return
      }
      if (rec !== undefined) {
        this.deps.runs.forget(continuation.runId)
        this.warnOnce('dead-continuation:' + continuation.runId, deadNoResult
          ? `agy run ${continuation.runId} settled without a consumable result — retrying this step instead of replaying it`
          : `agy run ${continuation.runId} settled in ${deadFailure?.code ?? ''} — retrying this step instead of replaying it`
            + (deadRevivable ? ' with a fresh process' : (deadFailure?.code === Err.NETWORK && this.sharesSingleEgress() ? ' on the same account (shared egress)' : ' on another account')))
      } else {
        this.warnOnce('stale-continuation:' + continuation.runId, `agy run ${continuation.runId} is no longer available in memory (server restarted?) — falling back to fresh turn prompt assembly`)
      }
    }

    const forcedPlan = !isAux && !!sessionKey && (this.deps.consumeForcedPlanMode?.(sessionKey) ?? false)
    const agyPermissionMode = effectivePermissionMode(permissionMode, Boolean(bridgeTools.planExit) || forcedPlan, isAux)
    const model = resolveModelSlug(options.model)
    const effort = resolveAttemptEffort({
      model, cfg, entry: findEntry(this.deps.catalog.get(), model), requestedEffort: options.reasoningEffort,
      suppressEffort, pinLowEffort: policy.pinLowEffort, isEffortUnsupported: (m) => this.isEffortUnsupported(m),
    })
    const messages = options.messages
    if (!isAux && cfg.rateLimitPerMinute > 0) {
      const { delayMs, slotAt } = this.spawnLimiter.reserveRateLimitSlot(cfg.rateLimitPerMinute)
      if (delayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => { clearTimeout(timer); this.spawnLimiter.cancelRateLimitSlot(slotAt); reject(new LlmError('aborted during rate-limit spacing', Err.AGY_ERROR)) }
          const timer = setTimeout(() => { options.signal?.removeEventListener('abort', onAbort); resolve() }, delayMs)
          options.signal?.addEventListener('abort', onAbort, { once: true })
        })
      }
    }
    const { account, family, activeModel } = yield* selectSessionAccountWithWait({
      deps: this.deps, cfg, options, model, isAux, isCompaction, isTitle, sessionKey, warnOnce: (k, m) => this.warnOnce(k, m),
    })
    if (account && !isAux && !options.agyQuotaModel) this.deps.pool?.markAccountActive(account.id, family)
    if (typeof options.agyOnAccount === 'function' && account) {
      try { options.agyOnAccount({ id: account.id, home: account.dir || process.env.HOME || homedir() }) } catch { /* contained */ }
    }
    const planPrompt = (fresh = false) => buildPromptPlan({
      bridgeServer: lease?.serverName, options, cfg, ctx, policy, account, model, activeModel,
      deps: {
        store: this.deps.store, ...(this.deps.readImage ? { readImage: this.deps.readImage } : {}),
        getActiveRun: (k) => this.activeRuns.promptView(k), recentlyCompactedSessions: this.recentlyCompactedSessions,
        deliverContext: (digest, k, dirs, opts) => deliverContext(digest, k, dirs, cfg, opts),
      },
    }, fresh)
    const plan = await planPrompt()
    let { prompt, binding } = plan
    const { persistBinding, sessionAccountKey, compactionNotice } = plan

    if (!isAux && sessionKey) {
      const now = Date.now()
      if (this.activeSessionPrompts.size > 100) for (const [k, v] of this.activeSessionPrompts) if (now - v.startedAt >= 30_000) this.activeSessionPrompts.delete(k)
      const prevPrompt = this.activeSessionPrompts.get(sessionKey), liveRun = this.activeRuns.get(sessionKey)
      const runLive = !!liveRun && !liveRun.isSettled && !liveRun.isAbortRequested
      const identity = promptIdentity(prompt), lifecycleHop = !hasNewHumanTask(messages)
      const samePrompt = !!prevPrompt && (prevPrompt.prompt === identity || lifecycleHop)
      if (runLive && samePrompt) {
        const rescueFrom = liveRun.lastCutIndex !== null ? liveRun.lastCutIndex + 1 : null
        if (rescueFrom !== null) {
          this.deps.log?.(`${lifecycleHop ? 'lifecycle-continuation rescue: no new human turn for live agy run ' : 'duplicate-debounce rescue: identical prompt for a live agy run '}${liveRun.runId} — re-driving from event ${rescueFrom} instead of throwing BUSY`)
          this.activeSessionPrompts.set(sessionKey, { prompt: identity, startedAt: now, inFlight: true })
          lease?.resume()
          yield* driveSpanImpl(this.deps, liveRun, rescueFrom, mirrorFlag, isCodeMode, goalContext, bridgeTools, options.signal, undefined, false, sessionKey)
          holdIfLive(liveRun); return
        }
        throw new LlmError(lifecycleHop
          ? 'Duplicate request ignored: a harness continuation arrived while the same request is still running for this session.'
          : 'Duplicate request ignored: an identical request is already running for this session.', Err.BUSY)
      }
      if (samePrompt && prevPrompt?.inFlight && !liveRun && now - prevPrompt.startedAt < 2_000) {
        throw new LlmError('Duplicate request ignored: an identical request is already running for this session.', Err.BUSY)
      }
      if (runLive && !samePrompt) {
        if (liveRun.hasResult && !(await waitForRunSettle(liveRun, 1_500))) this.deps.log?.('previous agy run did not exit within 1.5s after producing its result — preempting it')
        const wasConsumable = liveRun.hasConsumableResult
        if (!liveRun.isSettled) {
          const liveCid = (liveRun.accountHome ?? '') === (account?.dir ?? '') ? liveRun.conversationId : null
          if (!wasConsumable) {
            if (liveCid !== null && binding === undefined && sessionAccountKey) {
              binding = { conversationId: liveCid, lastMessageCount: Math.max(0, plan.lastAssistantIdx + 1), updatedAt: Date.now(), model: plan.currentModel, interrupted: true }
            } else if (binding !== undefined) binding.interrupted = true
          }
          liveRun.markAbortRequested(); liveRun.requestAbort?.()
          if (!(await waitForRunSettle(liveRun, 3_500))) {
            this.warnOnce('settle-timeout:' + sessionKey, 'the preempted agy run did not exit within 3.5s — starting the replacement anyway; its late write-back is ignored because the newer run owns the session')
          }
          if (!wasConsumable && !prompt.includes(INTERRUPTION_NOTICE)) prompt = withInterruptionNotice(prompt, promptBudgetBytes(cfg))
        }
      }
      if (liveRun && !liveRun.isSettled && liveRun.isAbortRequested) await waitForRunSettle(liveRun, 1_500)
      this.activeSessionPrompts.set(sessionKey, { prompt: identity, startedAt: now, inFlight: true })
      let lastUser: { source?: { kind?: unknown; form?: unknown } } | undefined
      for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === 'user') { lastUser = messages[i] as { source?: { kind?: unknown; form?: unknown } }; break }
      if (!isAgyLinkNoticeSource(lastUser?.source)) this.deps.backgroundObserver?.onHumanTurn?.(sessionKey)
      this.deps.backgroundObserver?.onAttemptStart?.(sessionKey)
    }

    const d = this.deps
    const attemptDeps: AttemptDeps = {
      acquire: (s) => d.acquire(s), pool: d.pool, runs: d.runs, store: d.store, log: d.log, onParser: d.onParser, onRun: d.onRun,
      clearInFlightPrompt: (k, p) => this.clearInFlightPrompt(k, p), ...this.activeRuns.attemptHooks(),
      noteNetworkFailure: (k) => this.failover.noteNetworkFailure(k), clearNetworkStreak: (k) => this.failover.clearNetworkStreak(k),
      dropFailoverBudget: (k) => this.failover.dropBudget(k), clearRateLimitFailover: (k) => this.failover.clearRateLimit(k),
      sharesSingleEgress: () => this.sharesSingleEgress(), lastAccountSpawnTime: this.lastAccountSpawnTime, minSpawnIntervalMs: this.minSpawnIntervalMs, spawnLimiter: this.spawnLimiter,
      ...(d.onAccountUsed ? { onAccountUsed: d.onAccountUsed } : {}), ...(d.ensureFreshToken ? { ensureFreshToken: d.ensureFreshToken } : {}),
      ...(d.runAcp ? { runAcp: d.runAcp } : {}), ...(d.bindBridgeRoute ? { bindBridgeRoute: d.bindBridgeRoute } : {}), ...(d.agyVersion ? { agyVersion: d.agyVersion } : {}), ...(d.resolveAgyVersion ? { resolveAgyVersion: d.resolveAgyVersion } : {}),
      ...(d.backgroundObserver ? { backgroundObserver: d.backgroundObserver } : {}), ...(d.appendAcpNotice ? { appendAcpNotice: d.appendAcpNotice } : {}),
      ...(d.noteAcpReport ? { noteAcpReport: d.noteAcpReport } : {}), ...(d.reinstallCredentialSlot ? { reinstallCredentialSlot: d.reinstallCredentialSlot } : {}),
    }
    const attemptInput: AttemptInput = {
      bridgeRoute: lease?.bind(JSON.stringify([account?.id, permissionMode, options.agyTransport ?? cfg.transport, options.agySandbox ?? cfg.sandbox, options.agyAgent ?? cfg.agent, cfg.mcpBridgeScope, cfg.mcpToolAllowlist])),
      cfg, bin, permissionMode: agyPermissionMode, sessionKey, workspaceRoot, isAux, isBackgroundAux: isCompaction || isTitle || isReview || isCustomAux,
      account, prompt, model, activeModel, effort, addDirs: plan.addDirs, persistBinding, binding, messages,
      newlySentImageIds: plan.newlySentImageIds, systemWatermarks: plannedWatermarks(plan),
      freshPromptPlan: cfg.forwardSystemPrompt ? () => planPrompt(true) : undefined,
      ...(plan.stagedImages.length > 0 ? { stagedImages: plan.stagedImages } : {}),
      sessionAccountKey, family, signal: options.signal, agyOnEvent: options.agyOnEvent,
      ...(options.agyQuotaModel !== undefined ? { quotaModel: options.agyQuotaModel } : {}),
      ...(options.agyAvoidAccountIds !== undefined ? { avoidAccountIds: options.agyAvoidAccountIds } : {}),
      ...resolveAttemptOverrides(options, cfg),
    }
    const pendingToken = !isAux && sessionKey && account ? this.activeRuns.setPending(sessionKey, account.id, family) : undefined
    try {
      const rec = yield* runAgyAttempt(attemptDeps, attemptInput)
      yield* driveSpanImpl(this.deps, rec, 0, mirrorFlag, isCodeMode, goalContext, bridgeTools, options.signal, compactionNotice, false, sessionKey)
      holdIfLive(rec)
    } finally { if (pendingToken !== undefined) this.activeRuns.clearPending(sessionKey, pendingToken) }
  }
}
