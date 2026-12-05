import { LlmError, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { withRunLogTail } from './failure-log-tail.ts'
import {
  Err, extractAgyFailureBanner, extractAgyQuotaBanner, isAgyFailureBanner, isHardQuotaResultError, isTransportFailure,
  looksLikeAuthFailure, looksLikeAuthVerificationJitter, looksLikeRateLimit, looksLikeTosViolation, networkRetryDelayMs,
  TrailingBannerTracker, type AgyEvent, type PluginConfig,
} from '../common/types.ts'
import type { LiveQuotaFailoverState } from './quota-failover.ts'
import { readAgyRunLogText, type AgyLogSnapshot } from '../host/agy-log.ts'
import { IDLE_GRACE_NO_REPLY_NOTICE, recoverFinalReply } from './idle-grace-reply.ts'
import type { RunRecording } from '../host/recording.ts'
import type { StreamJsonParser } from '../host/parser.ts'
import type { RunningProcess } from '../host/runner.ts'
import { markRequestDone } from '../runtime/agy/reaper.ts'
import { AbortedWaitError, WaitTimeoutError, acquireCredentialSlot, credentialSlotMutex, SlotUnavailableError } from '../host/credential-slot.ts'
import { detectSystemProxy } from '../host/wincred.ts'
import { supportsSshIsolation } from '../runtime/agy/env.ts'
import { classifyFailure, type AttemptFailure } from './failure.ts'
import { finalizeAttempt } from './finalize.ts'
import { STATUS_NOTICE_BLOCK_INDEX, awaitWithNotices } from './notices.ts'
import {
  abortableDelay, brief, buildSpawnArgs, createAttemptRecorder, createAttemptSlot, orchestratorSettingsCoveredByAcp,
  resolveEffectiveAgySettings, sanitizeAndTrimPrompt,
  type AttemptDeps, type AttemptInput, type AttemptRecorder, type AttemptSlot, type SpawnPlan,
} from './attempt.ts'
import { startAttemptProcess, type SpawnedAttempt } from './attempt-spawn.ts'

const RE_EOL = /\r?\n/
const RE_LOG_QUOTA_HINT = /(?:errorreport\.go|session\.go).*?(?:RESOURCE_EXHAUSTED|Individual quota reached|QUOTA_EXHAUSTED)/i

function createDispatchHeartbeat(deps: AttemptDeps, startedAt: number) {
  let timer: NodeJS.Timeout | null = null
  return {
    start: () => {
      if (timer !== null) return
      timer = setInterval(() => {
        const mins = Math.max(1, Math.round((Date.now() - startedAt) / 60_000)), m = credentialSlotMutex
        deps.log?.(`agy dispatch still waiting: ${mins}m — credential slot queue: ${m.waiting} waiter(s), ${m.pending - m.waiting} holder(s) (another session may be running a long agy tool) — the turn is waiting for the slot; press Stop to cancel`)
      }, 120_000)
      timer.unref?.()
    },
    stop: () => { if (timer !== null) { clearInterval(timer); timer = null } },
  }
}

async function acquireSlotLease(deps: AttemptDeps, input: AttemptInput, dispatchHardCapMs: number): Promise<Awaited<ReturnType<typeof acquireCredentialSlot>>> {
  if (process.env.NODE_TEST_CONTEXT !== undefined) return undefined
  const { cfg, account, signal } = input
  if (process.platform === 'win32' && account?.dir && !account.systemHome) {
    let ver = deps.agyVersion?.() ?? null
    if (ver === null && deps.resolveAgyVersion) ver = await deps.resolveAgyVersion().catch(() => null)
    if (supportsSshIsolation(ver)) return undefined
  }
  return acquireCredentialSlot(account ?? undefined, deps.pool, {
    baseDir: deps.pool?.dir, proxyUrl: account?.proxyUrl || cfg.proxyUrl || detectSystemProxy() || undefined,
    log: (msg) => deps.log?.(msg), signal, dispatchTimeoutMs: dispatchHardCapMs,
    parallel: cfg.parallelSameAccount, respectExternalSignIn: cfg.respectExternalSignIn,
  })
}

export async function* dispatchCredentialSlot(deps: AttemptDeps, input: AttemptInput): AsyncGenerator<StreamChunk, AttemptSlot, void> {
  const { cfg, sessionKey, prompt } = input
  const dispatchHardCapMs = cfg.dispatchTimeoutMinutes > 0 ? cfg.dispatchTimeoutMinutes * 60_000 : 0
  const heartbeat = createDispatchHeartbeat(deps, Date.now())
  let release: (() => void) | null = null, slotLease: Awaited<ReturnType<typeof acquireCredentialSlot>>
  let granted = false, currentAccount = input.account, backoffMs = 2_000, abandoned = false, settled = false
  const maxAttempts = 1 + Math.max(0, cfg.dispatchRetries)
  try {
    for (let attempt = 1; attempt <= maxAttempts && !granted; attempt++) {
      try {
        const pending = deps.acquire(input.signal)
        void pending.then((late) => { if (abandoned) { try { late() } catch {} } }, () => {})
        release = yield* awaitWithNotices(pending, {
          intervalMs: 20_000, escalate: 3, maxIntervalMs: 9 * 60_000,
          notice: (ms) => `[agy] Waiting for the agy credential slot: another session is running (${Math.max(1, Math.round(ms / 60_000))}m elapsed). Only one agy identity can hold the system credential slot on this machine at a time; it will start automatically — press Stop to cancel.`,
        })
        heartbeat.start()
        slotLease = await acquireSlotLease(deps, { ...input, account: currentAccount }, dispatchHardCapMs)
        granted = true
      } catch (e) {
        release?.(); release = null
        if (e instanceof SlotUnavailableError && currentAccount && deps.pool) {
          if (e.target !== 'primary' || Boolean(currentAccount.systemHome) || !currentAccount.dir) deps.pool.markAuthRequired(currentAccount.id, e.message)
          const next = attempt < maxAttempts ? deps.pool.selectAccount(input.family, input.activeModel) : undefined
          if (next && next.id !== currentAccount.id) {
            deps.log?.(`slot unavailable on ${currentAccount.id}: ${e.message} — failed over to ${next.id}`)
            yield { type: 'reasoning-delta', index: STATUS_NOTICE_BLOCK_INDEX, text: `[agy] Account credential unavailable; automatically switching to available account ${next.alias || next.id}...\n` }
            currentAccount = next; input.account = next; heartbeat.stop()
            await abortableDelay(backoffMs, input.signal, 'request aborted during dispatch backoff')
            backoffMs = Math.min(backoffMs * 2, 15_000); continue
          }
        }
        if (e instanceof AbortedWaitError) throw new LlmError('request aborted while waiting for the agy credential slot', Err.AGY_ERROR)
        if (e instanceof WaitTimeoutError) {
          if (attempt < maxAttempts) {
            const secs = Math.round(backoffMs / 1000)
            deps.log?.(`agy dispatch attempt ${attempt}/${maxAttempts} timed out after ${cfg.dispatchTimeoutMinutes}m waiting for the credential slot — releasing and retrying in ${secs}s`)
            yield { type: 'reasoning-delta', index: STATUS_NOTICE_BLOCK_INDEX, text: `[agy] Credential-slot wait exceeded ${cfg.dispatchTimeoutMinutes}m — re-queueing (retrying in ${secs}s, attempt ${attempt + 1}/${maxAttempts}).\n` }
            heartbeat.stop(); await abortableDelay(backoffMs, input.signal, 'request aborted during dispatch backoff')
            backoffMs = Math.min(backoffMs * 2, 15_000); continue
          }
          throw new LlmError(`could not take the agy credential slot within ${cfg.dispatchTimeoutMinutes}m (another run may be wedged holding it). Check the console for the dispatch heartbeat, restart DSH if a run is truly stuck.`, Err.TIMEOUT)
        }
        throw new LlmError(e instanceof SlotUnavailableError ? e.message : brief(String(e)), Err.AGY_ERROR)
      }
    }
    settled = true
  } catch (e) { settled = true; heartbeat.stop(); deps.clearInFlightPrompt(sessionKey, prompt); throw e }
  finally { if (!settled) abandoned = true }
  heartbeat.stop()
  return createAttemptSlot(release, slotLease, deps.log)
}

function trailingAgyFailureBanner(rec: RunRecording): string | null {
  const tracker = new TrailingBannerTracker()
  for (let i = 0; i < rec.length; i++) { const ev = rec.eventAt(i); if (ev && ev.kind !== 'result') tracker.note(ev) }
  return tracker.current
}

function classifyRun(input: {
  cfg: PluginConfig; outcome: Awaited<RunningProcess['outcome']>; parser: StreamJsonParser; rec: RunRecording
  runLogHome: string; runLogsBefore: AgyLogSnapshot; quotaFailover: LiveQuotaFailoverState | null
}): { failure: AttemptFailure | null; rawErrText: string; runLogText: string; silentTimeout: boolean } {
  const { cfg, outcome, parser, rec, runLogHome, runLogsBefore, quotaFailover } = input
  const r = rec.getResultEvent(), u = rec.lastUsage ?? rec.finalUsage({})
  const zeroUsageTos = r !== null && (u?.input_tokens ?? 0) === 0 && (u?.output_tokens ?? 0) === 0 && looksLikeTosViolation(r.response)
  const errorResponseHardQuota = r !== null && isHardQuotaResultError(r.ok, r.error, r.response)
  const failureBanner = (r !== null ? (extractAgyFailureBanner(r.response) ?? (!r.ok && r.error && isAgyFailureBanner(r.error) ? r.error : undefined)) : undefined) ?? trailingAgyFailureBanner(rec) ?? undefined
  const liveQuota = quotaFailover !== null
  const consumable = !liveQuota && r !== null && (r.ok || r.response !== '') && !zeroUsageTos && !(r !== null && !r.ok && looksLikeTosViolation(r.response)) && !errorResponseHardQuota && failureBanner === undefined
  const runLogText = readAgyRunLogText(runLogHome, runLogsBefore)
  const logQuotaHint = !consumable && !liveQuota ? runLogText.split(RE_EOL).filter((l) => RE_LOG_QUOTA_HINT.test(l)).slice(-2).join(' ') : ''
  const rawErrText = [
    outcome.stderrTail, parser.stats.lastResultError,
    !consumable && r && (!r.ok || zeroUsageTos || errorResponseHardQuota) ? (r.error ?? (errorResponseHardQuota ? (extractAgyQuotaBanner(r.response) ?? r.response) : r.response)) : '',
    failureBanner, liveQuota ? quotaFailover.rawErrorText : '', logQuotaHint,
  ].filter(Boolean).join(' ')
  const sawAuth = parser.stats.sawAuthFailure || looksLikeAuthFailure(outcome.stderrTail) || Boolean(parser.stats.lastResultError && looksLikeAuthFailure(parser.stats.lastResultError))
  const transportFailure = isTransportFailure({ rawErrText, authFailureText: parser.stats.authFailureText ?? '', stderrTail: outcome.stderrTail, stdoutHead: outcome.stdout, runLogText })
  const silentTimeout = !liveQuota && outcome.timedOut === true && outcome.stdout.trim() === ''
  const failure = classifyFailure({
    cfg, outcome: liveQuota ? { ...outcome, capped: false, timedOut: false, idleGraceTerminated: false } : outcome,
    parser, sawAuthFailure: liveQuota ? false : sawAuth, consumable, transportFailure: liveQuota ? false : transportFailure,
    keyringJitter: liveQuota ? false : looksLikeAuthVerificationJitter(runLogText), rawErrText,
    isRateLimit: liveQuota || looksLikeRateLimit(rawErrText), silentTimeout, ...(failureBanner !== undefined ? { failureBanner } : {}),
  })
  if (failure && liveQuota && failure.code === Err.RATE_LIMIT && parser.stats.lastResultError === undefined && outcome.stderrTail === '') {
    failure.message = 'Google Antigravity quota / rate limit reached (subagent/tool): ' + quotaFailover.errorText
  }
  return { failure: withRunLogTail(failure, runLogText), rawErrText, runLogText, silentTimeout }
}

export interface OutcomeContext extends SpawnedAttempt { recorder: AttemptRecorder; slot: AttemptSlot; spawn: SpawnPlan }

export async function handleAttemptOutcome(deps: AttemptDeps, input: AttemptInput, ctx: OutcomeContext): Promise<void> {
  const { recorder, slot, spawn, runLogHome, runLogsBefore } = ctx, { rec, parser } = recorder, { cfg, sessionKey } = input
  const outcome = await ctx.proc.outcome
  slot.releaseOnce(); recorder.flushTracker(); recorder.stop()
  deps.unregisterActiveRun(sessionKey, rec); deps.clearInFlightPrompt(sessionKey, spawn.prompt); recorder.drain(input.agyOnEvent)
  const quotaFailover = recorder.quotaFailover(), cooledInLiveFamilies = recorder.cooledInLiveFamilies(), conversationId = recorder.conversationId()
  if (!rec.hasConsumableResult && outcome.idleGraceTerminated && quotaFailover === null) {
    const synth: AgyEvent = {
      kind: 'result', conversationId: conversationId ?? '', ok: true,
      response: (conversationId === null ? '' : recoverFinalReply(conversationId, rec.accountHome)) || IDLE_GRACE_NO_REPLY_NOTICE,
      usage: rec.finalUsage({}), raw: {},
    }
    rec.append(synth); input.agyOnEvent?.(synth)
  }
  const { failure, rawErrText, runLogText, silentTimeout } = classifyRun({ cfg, outcome, parser, rec, runLogHome, runLogsBefore, quotaFailover })
  if (failure !== null) {
    if (failure.code === Err.NETWORK || failure.code === Err.OVERLOADED) failure.retryAfterMs = networkRetryDelayMs(deps.noteNetworkFailure(sessionKey))
    else deps.clearNetworkStreak(sessionKey)
  }
  const superseded = deps.isSuperseded(sessionKey, rec)
  try {
    await finalizeAttempt({
      rec, outcome, failure, store: deps.store, ...(deps.pool ? { pool: deps.pool } : {}), ...(input.account ? { account: input.account } : {}),
      family: input.family, persistBinding: input.persistBinding, sessionAccountKey: input.sessionAccountKey,
      ...(input.binding ? { binding: input.binding } : {}), conversationId, cwd: input.binding?.cwd || input.workspaceRoot,
      messages: input.messages, model: input.model, activeModel: input.activeModel, superseded, systemWatermarks: input.systemWatermarks,
      newlySentImageIds: input.newlySentImageIds, rawErrText, runLogText, silentTimeout, sessionKey, quotaFailover, cooledInLiveFamilies,
      ...(failure !== null ? { interruptedSubagents: recorder.activeSubagents?.() ?? [] } : {}),
      clearNetworkStreak: (k) => deps.clearNetworkStreak(k), dropFailoverBudget: (k) => deps.dropFailoverBudget(k),
      clearRateLimitFailover: (k) => deps.clearRateLimitFailover(k), sharesSingleEgress: () => deps.sharesSingleEgress(),
      ...(deps.onRun ? { onRun: deps.onRun } : {}), ...(deps.log ? { log: deps.log } : {}),
    })
    if (input.account !== undefined) deps.onAccountUsed?.(input.account.id, input.family)
  } finally {
    if (cfg.agyReaper && ctx.proc?.child?.pid !== undefined) markRequestDone(ctx.proc.child.pid)
    rec.settle(failure)
    if (!input.isAux && sessionKey !== '') {
      deps.backgroundObserver?.onAttemptSettled?.({
        sessionKey, conversationId, ...(rec.accountHome === undefined ? {} : { accountHome: rec.accountHome }),
        transport: 'cli', recording: rec, failure, superseded,
      })
    }
  }
}

export async function* runAgyAttempt(deps: AttemptDeps, input: AttemptInput): AsyncGenerator<StreamChunk, RunRecording, void> {
  const attemptInput: AttemptInput = { ...input, prompt: sanitizeAndTrimPrompt(input.prompt, input.cfg, deps.log) }
  const refresh = async (): Promise<void> => {
    if (attemptInput.account && deps.ensureFreshToken && await deps.ensureFreshToken(attemptInput.account).catch(() => false)) attemptInput.tokenRefreshedFor = attemptInput.account.id
  }
  await refresh()
  const initialAccountId = attemptInput.account?.id
  const slot = yield* dispatchCredentialSlot(deps, attemptInput)
  if (attemptInput.account?.id !== initialAccountId) await refresh()
  const effectiveAgySettings = resolveEffectiveAgySettings(attemptInput)
  if ((attemptInput.transport ?? attemptInput.cfg.transport) === 'acp' && deps.runAcp && !attemptInput.jsonSchema && (!effectiveAgySettings || orchestratorSettingsCoveredByAcp(attemptInput))) {
    const acpRec = await deps.runAcp(deps, attemptInput, slot).catch(() => null)
    if (acpRec !== null) return acpRec
    if (input.binding && !attemptInput.binding && input.systemWatermarks?.nextSystemHash && !attemptInput.systemWatermarks?.nextSystemHash) {
      slot.releaseOnce(); deps.clearInFlightPrompt(input.sessionKey, attemptInput.prompt)
      throw new LlmError('Unable to restore the full prompt after ACP session reset', Err.PROCESS_EXIT)
    }
  }
  const recorder = createAttemptRecorder(deps, attemptInput.cfg, attemptInput.account, attemptInput.binding?.conversationId, true, { family: attemptInput.family, activeModel: attemptInput.activeModel }, attemptInput.isBackgroundAux === true)
  recorder.setTrackerSession?.(attemptInput.sessionKey)
  const spawn = buildSpawnArgs(attemptInput, recorder.printTimeoutMinutes, deps.log)
  let spawned: Awaited<ReturnType<typeof startAttemptProcess>>
  try { spawned = await startAttemptProcess(deps, attemptInput, spawn, recorder, slot) }
  catch (err) { recorder.stop(); recorder.rec.settle({ kind: 'error', code: Err.PROCESS_EXIT, message: 'spawn failed: ' + brief(String(err)) }); throw err }
  void handleAttemptOutcome(deps, attemptInput, { ...spawned, recorder, slot, spawn }).catch((err) => {
    slot.releaseOnce(); recorder.rec.settle({ kind: 'error', code: Err.PROCESS_EXIT, message: 'internal error: ' + brief(String(err)) })
  })
  return recorder.rec
}
