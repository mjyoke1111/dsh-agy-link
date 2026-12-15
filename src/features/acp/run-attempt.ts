import { Err, extractAgyQuotaBanner, isNonConsumableResultError, isTransportFailure, looksLikeAuthFailure, raceAbort, type AgyEvent } from '../../common/types.ts'
import { readAccountCredential } from '../../domain/credentials/backup.ts'
import { accountTokenFilePath } from '../../domain/credentials/docs.ts'
import { logSize, readLogSlice } from '../../host/agy-log.ts'
import { resolveModelSlug } from '../../host/models.ts'
import type { RunRecording } from '../../host/recording.ts'
import { ensureIsolatedKeychain } from '../../host/runner.ts'
import { createAttemptRecorder, type AttemptDeps, type AttemptInput, type AttemptSlot } from '../../provider/attempt.ts'
import { createLiveQuotaController, reportDirectToolQuota } from '../../provider/quota-failover.ts'
import { supportsSshIsolation } from '../../runtime/agy/env.ts'
import { buildAgyEnv } from '../../runtime/net/account-env.ts'
import { beginOrchestrationTurn, instrumentTurn } from '../orchestration/instrument.ts'
import { SubagentTracker } from '../subagent/tracker.ts'
import { healAcpAuthOnce, isAcpPreStreamAuthError } from './auth-heal.ts'
import { AcpBannerGate } from './banner-gate.ts'
import { createBackgroundWaitMonitor, persistInterimAcpBinding } from './bg-wait-notice.ts'
import { reportAcpCacheTurn } from './cache-turn.ts'
import type { AcpProcess } from './client.ts'
import { noteContextWindow } from './context-window.ts'
import { prepareOrchestratorSettingsForAcp } from './orchestrator-prep.ts'
import type { AcpSessionPool } from './pool.ts'
import { buildPromptFailure } from './prompt-failure.ts'
import { acpPromptResultToAgyEvent, acpUpdateToAgyEvents, createAcpStreamState } from './protocol.ts'
import { rebuildAcpSession } from './rebuild.ts'
import type { AcpStdioMcpServer } from './session-ops.ts'
import { buildAcpPromptOutcome, finishAcpAttempt, identityFailureKind, isAgyFailureBanner, recoverAcpPromptResult, settleEarlyAbort, settleIdentityFailure, TrailingBannerTracker, type AcpPromptOutcome } from './settle.ts'
import { AcpTranscriptUsageTailer, flushTranscriptUsageSamples } from './transcript-usage.ts'
import { bindAcpPermissionBridge, FIRST_OUTPUT_GATE_MS, firstLine, formatScheduleReleaseNotice, loadInlineAcpImages, maybeWarnRestrictedSubagent, mergeAddDirs, resolveAcpPromptBudgets } from './turn-format.ts'

export { isAgyFailureBanner, shouldSelfHealAcpResult } from './settle.ts'

async function runAcpPrompt(opts: {
  deps: AttemptDeps; input: AttemptInput; recorder: ReturnType<typeof createAttemptRecorder>
  proc: AcpProcess; sid: string; prompt: string; onFirstOutput?: () => void
  hasBackgroundWork?: boolean; checkBackgroundWork?: () => boolean | Promise<boolean>
  sessionStatus: 'created' | 'resumed' | 'loaded' | 'cached' | 'rebuilt'
}): Promise<AcpPromptOutcome> {
  const { deps, input, recorder, proc, sid, prompt, onFirstOutput, hasBackgroundWork, checkBackgroundWork, sessionStatus } = opts
  const { cfg, account } = input, startedAt = Date.now(), streamState = createAcpStreamState()
  let emittedAny = false, sawRealOutput = false, sawText = false, sawThinking = false, sawTools = false
  let failedBanner: string | undefined, quotaCancelled = false, warnedRestrictedSubagent = false, keepaliveTurn: (() => void) | null = null
  const banners = new TrailingBannerTracker(), bannerGate = new AcpBannerGate(banners)
  const stderrOffset = proc.stderrOffset(), logFile = proc.logFilePath, logOffset = logSize(logFile)
  const roundStderr = () => proc.readStderrSince(stderrOffset)
  const roundLog = () => (logFile === null ? '' : readLogSlice(logFile, logOffset))

  const quotaCtrl = createLiveQuotaController({
    pool: deps.pool, account, inputFamily: input.family, activeModel: input.activeModel,
    emitNotice: (stepKey, text) => recorder.rec.append({ kind: 'step', stepKey, stepKind: 'subagent', text, raw: {} }),
    onTriggerKill: () => { quotaCancelled = true; proc.cancelSession(sid) },
  })
  const subTracker = !input.isAux && sid ? new SubagentTracker({
    conversationId: sid, sessionKey: input.sessionKey, resumed: Boolean(input.binding?.conversationId),
    accountHome: recorder.rec.accountHome, log: deps.log,
    onEvent: (ev) => wiring.onEvent(ev), onQuotaExhausted: (info) => quotaCtrl.handleQuotaExhausted(info), noteActivity: () => keepaliveTurn?.(),
  }) : null
  const usageTailer = !input.isAux && sid ? new AcpTranscriptUsageTailer(sid, recorder.rec.accountHome) : null
  const bgWait = createBackgroundWaitMonitor(subTracker, recorder)
  const wiring = instrumentTurn({
    isAux: input.isAux, sessionKey: input.sessionKey, conversationId: sid, activeModel: input.activeModel,
    append: (ev) => recorder.rec.append(ev), learnWindow: (model, size) => noteContextWindow(model, size),
  })
  wiring.resume()
  const flushTranscriptUsage = () => flushTranscriptUsageSamples(usageTailer, (ev) => recorder.rec.append(ev), (s) => wiring.noteTranscriptSample(s))
  const unbindPermission = bindAcpPermissionBridge(proc, sid, input, deps, streamState.dshApprovalRejections)

  try {
    subTracker?.start(); bgWait?.start()
    const { idleMs, longToolIdleMs, maxTurnMs, scheduleReleaseMs } = resolveAcpPromptBudgets(cfg, input)
    const inlineImages = await loadInlineAcpImages(proc.supportsImageBlocks, input.stagedImages, cfg.mediaMaxBytes)
    const emitEvent = (ev: AgyEvent, update: Record<string, unknown>) => {
      if (!sawRealOutput && ev.kind !== 'init' && !isAgyFailureBanner(streamState.accumulatedText) && extractAgyQuotaBanner(streamState.accumulatedText) === undefined) {
        sawRealOutput = true; onFirstOutput?.()
      }
      if (ev.kind === 'step') {
        if (ev.stepKind === 'text' && ev.text.trim()) sawText = true
        else if (ev.stepKind === 'thinking' && ev.text.trim()) sawThinking = true
        else if (ev.stepKind === 'tool') {
          sawTools = true
          if (!cfg.nativeSubagents && !input.isAux) warnedRestrictedSubagent = maybeWarnRestrictedSubagent(ev.tool?.name, recorder.rec, warnedRestrictedSubagent, deps.log)
        }
      }
      recorder.rec.append(ev); bgWait?.noteEvent(ev); wiring.noteStep(ev, update); input.agyOnEvent?.(ev); reportDirectToolQuota(quotaCtrl, ev)
    }
    const flushBannerGate = () => { for (const item of bannerGate.flush()) emitEvent(item.ev, item.update) }
    const checkBg = (): boolean | Promise<boolean> => {
      if (subTracker && (subTracker.activeBackgroundTasks().length > 0 || subTracker.activeSubagents().length > 0)) return true
      return checkBackgroundWork ? checkBackgroundWork() : false
    }
    const runOnePrompt = (promptText: string, includeImages: boolean) => proc.prompt({
      sessionId: sid, text: promptText, ...(includeImages && inlineImages.length > 0 ? { images: inlineImages } : {}),
      timeoutMs: idleMs, idleTimeoutMs: idleMs, longToolIdleMs, maxTurnMs, onKeepaliveReady: (trigger) => { keepaliveTurn = trigger },
      ...(hasBackgroundWork ? { hasBackgroundWork: true } : {}), ...(scheduleReleaseMs > 0 ? { scheduleReleaseMs, checkBackgroundWork: checkBg } : {}),
      onScheduleRelease: ({ delayMs }) => {
        const { secs, text } = formatScheduleReleaseNotice(delayMs)
        recorder.rec.append({ kind: 'step', stepKey: `acp-schedule-release-${secs}s`, stepKind: 'subagent', text, state: 'DONE', raw: { kind: 'schedule-release', delayMs } })
        deps.log?.(`acp: released the turn for a pending one-shot schedule (${secs}s); background wakeup will re-open it`)
      },
      ...(input.signal ? { signal: input.signal } : {}),
      onUpdate: (update) => {
        const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
        if (kind === 'tool_call' || kind === 'tool_call_update' || kind === 'usage_update') flushTranscriptUsage()
        wiring.noteUpdate(update)
        for (const ev of acpUpdateToAgyEvents(sid, update, streamState)) { emittedAny = true; for (const item of bannerGate.push(ev, update)) emitEvent(item.ev, item.update) }
      },
    })

    let result = await runOnePrompt(prompt, true)
    flushBannerGate(); subTracker?.flush()
    if (usageTailer) for (let attempt = 0; attempt < 4 && flushTranscriptUsage() === 0; attempt++) await new Promise((r) => setTimeout(r, 40))
    let liveQf = quotaCtrl.failoverState()
    if (liveQf !== null) throw new Error(liveQf.rawErrorText)

    const isCancelled = () => recorder.rec.isAbortRequested || result.stopReason === 'cancelled' || result.stopReason === 'canceled'
    const canRetryTurn = () => !input.isAux && !input.signal?.aborted && !quotaCancelled && !isCancelled()
    const { resEv, selfHealed, danglingBanner } = await recoverAcpPromptResult({
      deps, input, sid, initialResEv: acpPromptResultToAgyEvent(sid, result, streamState.accumulatedText, streamState.lastContextUsed),
      banners, flags: () => ({ sawText, sawThinking, sawTools, sawRealOutput }), canRetryTurn,
      nudgeAndRefresh: async () => {
        streamState.accumulatedText = ''; banners.reset(); bannerGate.reset()
        result = await runOnePrompt('Continue and provide your response.', false)
        flushBannerGate(); subTracker?.flush(); flushTranscriptUsage()
        liveQf = quotaCtrl.failoverState()
        if (liveQf !== null) throw new Error(liveQf.rawErrorText)
        return acpPromptResultToAgyEvent(sid, result, streamState.accumulatedText, streamState.lastContextUsed)
      },
    })
    if (!input.isAux) reportAcpCacheTurn({ deps, input, sessionStatus, lastUsage: recorder.rec.lastUsage, envelopeUsage: resEv.kind === 'result' ? resEv.usage : undefined, selfHealed })
    const quotaBanner = resEv.kind === 'result' ? (extractAgyQuotaBanner(resEv.response) ?? extractAgyQuotaBanner(resEv.error)) : undefined
    if (quotaBanner !== undefined) throw new Error(quotaBanner)
    if (!quotaCancelled && isCancelled()) return { ...buildAcpPromptOutcome({ kind: 'aborted', code: Err.AGY_ERROR, message: 'ACP prompt cancelled' }, startedAt, roundStderr(), quotaCtrl.cooledFamilies()), ...(subTracker ? { interruptedSubagents: subTracker.activeSubagents() } : {}) }
    if (resEv.kind === 'result' && !resEv.ok && (resEv.response === '' || isNonConsumableResultError(resEv.ok, resEv.error, resEv.response))) throw new Error(resEv.error ?? 'ACP prompt returned error without response')
    if (sawRealOutput && danglingBanner !== null) { failedBanner = danglingBanner; throw new Error(`ACP prompt ended with upstream error banner: ${firstLine(danglingBanner)}`) }
    recorder.rec.append(resEv); input.agyOnEvent?.(resEv)
    if (!sawRealOutput) {
      const errText = roundStderr(), logText = roundLog(), combined = `${errText} ${logText}`
      if (isTransportFailure({ rawErrText: errText, authFailureText: '', stderrTail: errText, stdoutHead: '', runLogText: logText })) throw new Error(`ACP prompt returned an empty turn: ${firstLine(combined) || 'transport failure'}`)
      if (looksLikeAuthFailure(combined)) throw new Error(`ACP prompt returned an empty turn (authentication): ${firstLine(combined)}`)
      if (danglingBanner !== null) failedBanner = danglingBanner
      throw new Error(`ACP prompt returned an empty turn: ${firstLine(streamState.accumulatedText.trim()) || 'agy produced no output for this request'}`)
    }
    return {
      ...buildAcpPromptOutcome(null, startedAt, roundStderr(), quotaCtrl.cooledFamilies()),
      ...(result._agyScheduleRelease === true ? { scheduleReleased: true } : {}),
    }
  } catch (err) {
    subTracker?.flush()
    if (!input.signal?.aborted && !recorder.rec.isAbortRequested) { bannerGate.flush(); failedBanner ??= banners.current ?? undefined }
    return {
      ...buildPromptFailure({
        cfg, deps, input, rec: recorder.rec, err, stderrText: roundStderr(), logText: roundLog(),
        quotaFailover: quotaCtrl.failoverState(), quotaCancelled, emittedAny, sawRealOutput,
        cooledInLiveFamilies: quotaCtrl.cooledFamilies(), startedAt, ...(failedBanner !== undefined ? { failureBanner: failedBanner } : {}),
      }),
      ...(subTracker ? { interruptedSubagents: subTracker.activeSubagents() } : {}),
    }
  } finally {
    unbindPermission(); bgWait?.stop(); subTracker?.stop(); wiring.settle()
    if (sawRealOutput) deps.clearNetworkStreak(input.sessionKey)
  }
}

export async function runAcpAttempt(
  pool: AcpSessionPool, deps: AttemptDeps, input: AttemptInput, slot: AttemptSlot, mcpServers?: readonly AcpStdioMcpServer[],
): Promise<RunRecording | null> {
  const { cfg, account, sessionKey, workspaceRoot } = input
  if (input.signal?.aborted) return settleEarlyAbort(deps, input, slot, input.binding?.conversationId ?? null, 'request aborted before ACP session opened')
  if (account?.dir) { ensureIsolatedKeychain(account.dir); if (!account.systemHome) readAccountCredential(accountTokenFilePath(account, account.dir), deps.log) }
  const env = buildAgyEnv({ ...(account ? { account } : {}), cfg, ...(sessionKey ? { sessionId: sessionKey } : {}), telemetryFlags: cfg.disableTelemetry })
  if (input.bridgeRoute) env.DSH_MCP_ROUTE = input.bridgeRoute; else delete env.DSH_MCP_ROUTE

  let settingsTag: string | undefined
  if (!input.isAux) {
    const prep = prepareOrchestratorSettingsForAcp({ cfg, activeModel: input.activeModel, account, ...(deps.log ? { log: deps.log } : {}) })
    if (!prep.ok) return null
    settingsTag = prep.settingsTag
  }
  if (account && deps.ensureFreshToken && input.tokenRefreshedFor !== account.id) {
    const fresh = await raceAbort(deps.ensureFreshToken(account), input.signal, 'aborted').catch(() => false)
    if (input.signal?.aborted) return settleEarlyAbort(deps, input, slot, input.binding?.conversationId ?? null, 'request aborted during token pre-flight')
    if (!fresh) deps.log?.('acp: token pre-flight for ' + account.id + ' could not be refreshed')
  }

  let proc!: AcpProcess, sid = '', prompt = input.prompt, openedStatus: 'created' | 'resumed' | 'loaded' | 'cached' | 'rebuilt' = 'created'
  let agyVer = deps.agyVersion?.() ?? null
  if (process.platform === 'win32' && account?.dir && !account.systemHome && agyVer === null && deps.resolveAgyVersion) {
    agyVer = await raceAbort(deps.resolveAgyVersion(), input.signal, 'aborted').catch(() => null)
  }
  const usesSharedSlot = process.platform === 'win32' && !(account?.dir && !account.systemHome && supportsSshIsolation(agyVer))
  let identityRetried = false, authRetried = false
  let unbindRoute: (() => void) | undefined
  const releaseRoute = (): void => { unbindRoute?.(); unbindRoute = undefined }
  for (;;) {
    try {
      const procAddDirs = mergeAddDirs(cfg.mediaDir ? [cfg.mediaDir] : [], cfg.addDirs)
      proc = pool.acquireProcess({
        bin: input.bin, cwd: workspaceRoot, env,
        ...(sessionKey && !input.isAux ? { sessionKey } : {}),
        ...(account ? { accountId: account.id } : {}),
        mode: input.permissionMode, sandbox: input.sandbox ?? cfg.sandbox, agent: (input.agent ?? cfg.agent).trim(),
        ...(procAddDirs.length ? { addDirs: procAddDirs } : {}), preemptAutoUpdate: cfg.suppressAgyAutoUpdate,
        ...(account?.email ? { expectedEmail: account.email } : {}), ...(account?.dir && !account.systemHome ? { expectedIsolated: true } : {}),
        ...(settingsTag !== undefined ? { settingsTag } : {}), usesSharedSlot,
      })
      releaseRoute()
      if (proc.processRoute && input.bridgeRoute && proc.processRoute !== input.bridgeRoute) {
        unbindRoute = deps.bindBridgeRoute?.(proc.processRoute, input.bridgeRoute)
      }
      const resumeId = input.persistBinding ? input.binding?.conversationId : undefined
      const opened = await proc.openSession({
        cwd: resumeId && input.binding?.cwd ? input.binding.cwd : workspaceRoot, ...(resumeId ? { resumeId } : {}),
        addDirs: mergeAddDirs(input.addDirs, cfg.addDirs), ...(mcpServers ? { mcpServers } : {}),
        model: resolveModelSlug(input.activeModel || cfg.defaultModel), ...(input.effort ? { effort: input.effort } : {}),
        mode: input.permissionMode, ...(input.systemPromptAppend ? { systemPromptAppend: input.systemPromptAppend } : {}), ...(input.signal ? { signal: input.signal } : {}),
      })
      sid = opened.sessionId; openedStatus = opened.resumeFailed ? 'rebuilt' : opened.status
      if (opened.resumeFailed) { const rebuilt = await rebuildAcpSession({ deps, input, proc, previousSid: sid, workspaceRoot, ...(mcpServers ? { mcpServers } : {}) }); sid = rebuilt.sid; prompt = rebuilt.prompt }
      const verifiedTier = opened.planTier ?? proc.observedPlanTier
      if (account && verifiedTier !== undefined) deps.pool?.setAccountPlanTier?.(account.id, verifiedTier, 'acp')
      if (Array.isArray(proc.advertisedModelIds) && proc.advertisedModelIds.length > 0) deps.onAcpModels?.(proc.advertisedModelIds, account?.id)
      break
    } catch (err) {
      releaseRoute()
      const msg = err instanceof Error ? err.message : String(err)
      if (input.signal?.aborted) return settleEarlyAbort(deps, input, slot, input.binding?.conversationId ?? null, msg)
      const identityFailure = identityFailureKind(msg)
      if (identityFailure !== null) {
        pool.discardProcess(proc)
        if (!identityRetried && account && deps.reinstallCredentialSlot) {
          identityRetried = true; deps.log?.(`${msg} — reinstalling the credential slot and retrying the ACP process once`)
          if (deps.reinstallCredentialSlot(account)) continue
        } else {
          deps.log?.(`${msg} — ${identityFailure === 'mismatch' ? 'refusing to run on the wrong account' : 'retrying without quarantining the account'}`)
        }
        return await settleIdentityFailure(deps, input, slot, sid || null, msg, identityFailure)
      }
      if (isAcpPreStreamAuthError(msg)) {
        pool.discardProcess(proc)
        if (!authRetried && account) {
          authRetried = true; deps.log?.(`acp pre-stream auth failure (${msg}) — discarding process, refreshing credentials for ${account.alias || account.id}, and retrying once`)
          if (await healAcpAuthOnce({ deps, account, usesSharedSlot })) continue
        }
        deps.log?.(`acp pre-stream auth failure (${msg}) — discarded unauthenticated process, falling back to CLI -p`)
        return null
      }
      if (!proc.isAlive() || proc.sessionCount === 0) pool.discardProcess(proc)
      deps.log?.(`acp pre-stream failure (${msg}) — falling back to CLI -p transport`)
      return null
    }
  }

  let promptPromise: Promise<AcpPromptOutcome>
  let recorder!: ReturnType<typeof createAttemptRecorder>
  let handoff!: ReturnType<AttemptSlot['armHandoff']>
  let gate!: Promise<'stream' | 'done' | 'timeout'>
  try {
    if (input.signal?.aborted) { releaseRoute(); proc.cancelSession(sid); return settleEarlyAbort(deps, input, slot, sid, 'request aborted after ACP session opened') }

    recorder = createAttemptRecorder(deps, cfg, account, sid, false)
    beginOrchestrationTurn(input.isAux, sessionKey, sid)
    recorder.rec.family = input.family; recorder.setTrackerSession?.(input.sessionKey); recorder.streamCid = sid
    recorder.rec.requestAbort = () => { recorder.rec.markAbortRequested(); proc.cancelSession(sid) }
    if (!input.isAux && sessionKey) deps.registerActiveRun(sessionKey, recorder.rec)
    handoff = slot.armHandoff()
    const initEv = { kind: 'init' as const, conversationId: sid, raw: { transport: 'acp' } }
    recorder.rec.append(initEv); input.agyOnEvent?.(initEv)

    let gateSettled = false, releaseGate: (v: 'stream' | 'done' | 'timeout') => void = () => {}
    gate = new Promise<'stream' | 'done' | 'timeout'>((r) => { releaseGate = r })
    const settleGate = (v: 'stream' | 'done' | 'timeout') => { if (!gateSettled) { gateSettled = true; releaseGate(v) } }
    const gateTimer = setTimeout(() => settleGate('timeout'), FIRST_OUTPUT_GATE_MS); gateTimer.unref?.()

    const hasBgWork = () => pool.hasBackgroundWorkFor(sid, proc)
    promptPromise = runAcpPrompt({
      deps, input, recorder, proc, sid, prompt, hasBackgroundWork: hasBgWork(),
      checkBackgroundWork: () => hasBgWork() || pool.hasLiveWorkerChildren(proc), sessionStatus: openedStatus,
      onFirstOutput: () => { persistInterimAcpBinding({ deps, input, recorder, sid }); settleGate('stream') },
    }).finally(releaseRoute)
    const finishGate = () => { clearTimeout(gateTimer); settleGate('done') }
    promptPromise.then(finishGate, finishGate)
  } catch (err) {
    releaseRoute()
    throw err
  }

  const retirePoisonedProc = (res: AcpPromptOutcome) => {
    if (res.scheduleReleased === true) return
    const poisoned = res.failure?.code === Err.TIMEOUT || (typeof proc.hasPendingPromptFor === 'function' ? proc.hasPendingPromptFor(sid) : proc.isBusy)
    if (!poisoned) return
    if (!input.isAux && sessionKey && !deps.isSuperseded(sessionKey, recorder.rec) && res.failure?.kind !== 'aborted') {
      pool.noteAttemptSettled(sid, sessionKey, recorder.rec, recorder.rec.accountHome)
    }
    if (res.failure?.code === Err.TIMEOUT || proc.hasPendingPromptFor?.(sid)) proc.cancelSession?.(sid)
    pool.retireProcess(proc, res.failure?.code === Err.TIMEOUT ? 'timeout' : 'busy-leftover')
  }

  if (await gate === 'done') {
    const result = await promptPromise, failure = result.failure
    const retryOnCli = failure !== null && result.empty && failure.kind !== 'aborted' && failure.code !== Err.TIMEOUT &&
      failure.code !== Err.AUTH && failure.code !== Err.RATE_LIMIT && failure.code !== Err.ELIGIBILITY && result.keyringJitter !== true && !input.signal?.aborted
    if (retryOnCli) {
      deps.log?.(`acp turn produced no output (${failure.code}) — retiring process and retrying over CLI -p`)
      recorder.stop(); deps.unregisterActiveRun(sessionKey, recorder.rec); recorder.rec.settle(failure)
      pool.retireProcess(proc, 'empty-fallback'); return null
    }
    handoff?.onFirstEvent(); retirePoisonedProc(result)
    await finishAcpAttempt({ pool, deps, input, recorder, slot, proc, sid, result })
    return recorder.rec
  }

  handoff?.onFirstEvent()
  void promptPromise.then((result) => { retirePoisonedProc(result); return finishAcpAttempt({ pool, deps, input, recorder, slot, proc, sid, result }) }).catch((e: unknown) => {
    recorder.stop(); deps.unregisterActiveRun(sessionKey, recorder.rec); slot.releaseOnce(); deps.clearInFlightPrompt(sessionKey, input.prompt)
    recorder.rec.settle({ kind: 'error', code: Err.AGY_ERROR, message: String(e) })
  })
  return recorder.rec
}
