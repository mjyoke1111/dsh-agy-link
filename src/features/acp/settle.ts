import type { ManagedAccount, ModelFamily } from '../../common/pool-types.ts'
import { Err, extractAgyFailureBanner, failureBannerAfter, isAgyFailureBanner, isTransientUpstreamBanner, sleepWithAbort, TrailingBannerTracker, transientRetryDelayMs } from '../../common/types.ts'
import type { RunRecording } from '../../host/recording.ts'
import type { InterruptedSubagentRecord } from '../../host/sessions.ts'
import type { RunOutcome } from '../../host/runner.ts'
import { createAttemptRecorder, type AttemptDeps, type AttemptInput, type AttemptSlot } from '../../provider/attempt.ts'
import type { AttemptFailure } from '../../provider/failure.ts'
import { finalizeAttempt } from '../../provider/finalize.ts'
import type { LiveQuotaFailoverState } from '../../provider/quota-failover.ts'
import type { AcpProcess } from './client.ts'
import type { AcpSessionPool } from './pool.ts'
import type { acpPromptResultToAgyEvent } from './protocol.ts'
import { firstLine } from './turn-format.ts'

export { extractAgyFailureBanner, failureBannerAfter, isAgyFailureBanner, isTransientUpstreamBanner, sleepWithAbort, TrailingBannerTracker }

const INVALID_OUTPUT_RE = /model produced invalid output/i
const IDENTITY_UNPROVEN_RE = /^ACP identity unproven/i
const IDENTITY_MISMATCH_RE = /^ACP identity mismatch/i
export const MAX_ACP_MID_TURN_TRANSIENT_RETRIES = 2
export const transientAcpRetryDelayMs = transientRetryDelayMs

export interface AcpPromptFlags { sawText: boolean; sawThinking: boolean; sawTools: boolean; sawRealOutput: boolean }
export interface AcpPromptOutcome {
  failure: AttemptFailure | null; durationMs: number; stderr: string; rawErrText: string; runLogText: string
  silentTimeout: boolean; outcomeOverride?: RunOutcome; quotaFailover?: LiveQuotaFailoverState | null
  cooledInLiveFamilies?: ReadonlySet<ModelFamily>; empty: boolean; keyringJitter?: boolean; interruptedSubagents?: InterruptedSubagentRecord[]
  scheduleReleased?: boolean
}

export function shouldSelfHealAcpResult(resEv: ReturnType<typeof acpPromptResultToAgyEvent>, flags: { sawText: boolean; sawThinking: boolean; sawTools: boolean }): boolean {
  if (resEv.kind !== 'result' || flags.sawTools) return false
  if (INVALID_OUTPUT_RE.test(resEv.error ?? '') || INVALID_OUTPUT_RE.test(resEv.response)) return true
  return resEv.ok && !flags.sawText && flags.sawThinking && resEv.response.trim() === ''
}

export function extractTrailingAcpBanner(streamBanner: string | null, resEv: ReturnType<typeof acpPromptResultToAgyEvent>): string | null {
  if (streamBanner !== null) return streamBanner
  if (resEv.kind !== 'result') return null
  return extractAgyFailureBanner(resEv.response) ?? (resEv.error && isAgyFailureBanner(resEv.error) ? resEv.error : null)
}

export async function recoverAcpPromptResult(opts: {
  deps: AttemptDeps; input: AttemptInput; sid: string; initialResEv: ReturnType<typeof acpPromptResultToAgyEvent>
  banners: TrailingBannerTracker; flags: AcpPromptFlags | (() => AcpPromptFlags); canRetryTurn: () => boolean
  nudgeAndRefresh: () => Promise<ReturnType<typeof acpPromptResultToAgyEvent>>
}): Promise<{ resEv: ReturnType<typeof acpPromptResultToAgyEvent>; selfHealed: boolean; danglingBanner: string | null }> {
  const readFlags = () => (typeof opts.flags === 'function' ? opts.flags() : opts.flags)
  let resEv = opts.initialResEv, selfHealed = false
  if (opts.canRetryTurn() && shouldSelfHealAcpResult(resEv, readFlags())) {
    selfHealed = true; opts.deps.log?.(`acp self-heal: retrying empty/invalid model output on same session ${opts.sid}`)
    resEv = await opts.nudgeAndRefresh()
  }
  let retries = 0, danglingBanner = extractTrailingAcpBanner(opts.banners.current, resEv)
  while (retries < MAX_ACP_MID_TURN_TRANSIENT_RETRIES && readFlags().sawRealOutput && danglingBanner !== null && isTransientUpstreamBanner(danglingBanner) && opts.canRetryTurn()) {
    retries += 1; opts.deps.log?.(`acp mid-turn transient retry (${retries}/${MAX_ACP_MID_TURN_TRANSIENT_RETRIES}): ${firstLine(danglingBanner)}`)
    await sleepWithAbort(transientAcpRetryDelayMs(retries), opts.input.signal)
    if (!opts.canRetryTurn()) break
    resEv = await opts.nudgeAndRefresh(); danglingBanner = extractTrailingAcpBanner(opts.banners.current, resEv)
  }
  return { resEv, selfHealed, danglingBanner }
}

export const buildAcpPromptOutcome = (failure: AttemptFailure | null, startedAt: number, stderr: string, cooledInLiveFamilies: AcpPromptOutcome['cooledInLiveFamilies']): AcpPromptOutcome =>
  ({ failure, durationMs: Date.now() - startedAt, stderr, rawErrText: '', runLogText: '', silentTimeout: false, empty: false, cooledInLiveFamilies })

export async function settleAcpOutcome(opts: {
  deps: AttemptDeps; input: AttemptInput; rec: RunRecording; account: ManagedAccount | undefined; sid: string | null
  failure: AttemptFailure | null; durationMs: number; stderr: string; rawErrText: string; runLogText: string; silentTimeout: boolean
  quotaFailover?: LiveQuotaFailoverState | null; cooledInLiveFamilies?: ReadonlySet<ModelFamily>; outcomeOverride?: RunOutcome; interruptedSubagents?: readonly InterruptedSubagentRecord[]
}): Promise<void> {
  const { deps, input, rec, account, sid, failure, durationMs, stderr, rawErrText, runLogText, silentTimeout, quotaFailover, cooledInLiveFamilies, outcomeOverride, interruptedSubagents } = opts
  const outcome: RunOutcome = outcomeOverride ?? {
    code: failure ? 1 : 0, signal: null, timedOut: failure?.code === Err.TIMEOUT,
    aborted: failure?.kind === 'aborted' || Boolean(input.signal?.aborted), capped: false, stdout: '', stderrTail: stderr, durationMs,
  }
  await finalizeAttempt({
    rec, outcome, failure, store: deps.store, ...(deps.pool ? { pool: deps.pool } : {}), ...(account ? { account } : {}),
    family: input.family, persistBinding: input.persistBinding, sessionAccountKey: input.sessionAccountKey,
    ...(input.binding ? { binding: input.binding } : {}), conversationId: sid, cwd: input.binding?.cwd || input.workspaceRoot,
    messages: input.messages, model: input.model, activeModel: input.activeModel, superseded: deps.isSuperseded(input.sessionKey, rec),
    systemWatermarks: input.systemWatermarks, acpResultUsage: true, newlySentImageIds: input.newlySentImageIds,
    rawErrText, runLogText, silentTimeout, sessionKey: input.sessionKey,
    ...(quotaFailover !== undefined ? { quotaFailover } : {}), ...(cooledInLiveFamilies !== undefined ? { cooledInLiveFamilies } : {}), ...(interruptedSubagents?.length ? { interruptedSubagents } : {}),
    clearNetworkStreak: (k) => deps.clearNetworkStreak(k), dropFailoverBudget: (k) => deps.dropFailoverBudget(k),
    clearRateLimitFailover: (k) => deps.clearRateLimitFailover(k), sharesSingleEgress: () => deps.sharesSingleEgress(),
    ...(deps.onRun ? { onRun: deps.onRun } : {}), ...(deps.log ? { log: deps.log } : {}),
  })
}

export async function finishAcpAttempt(opts: {
  pool?: AcpSessionPool; deps: AttemptDeps; input: AttemptInput; recorder: ReturnType<typeof createAttemptRecorder>
  slot: AttemptSlot; proc: AcpProcess; sid: string; result: AcpPromptOutcome
}): Promise<void> {
  const { pool, deps, input, recorder, slot, proc, sid, result } = opts, { sessionKey } = input
  try {
    await settleAcpOutcome({
      deps, input, rec: recorder.rec, account: input.account, sid, failure: result.failure, durationMs: result.durationMs,
      stderr: result.stderr, rawErrText: result.rawErrText, runLogText: result.runLogText, silentTimeout: result.silentTimeout,
      ...(result.quotaFailover !== undefined ? { quotaFailover: result.quotaFailover } : {}),
      ...(result.cooledInLiveFamilies !== undefined ? { cooledInLiveFamilies: result.cooledInLiveFamilies } : {}),
      ...(result.outcomeOverride !== undefined ? { outcomeOverride: result.outcomeOverride } : {}),
      ...(result.interruptedSubagents?.length ? { interruptedSubagents: result.interruptedSubagents } : {}),
    })
    if (!input.isAux && input.account && result.failure === null) deps.onAccountUsed?.(input.account.id, input.family)
  } finally {
    recorder.stop(); deps.unregisterActiveRun(sessionKey, recorder.rec); slot.releaseOnce()
    deps.clearInFlightPrompt(sessionKey, input.prompt); recorder.rec.settle(result.failure)
    if (input.isAux && !input.persistBinding && typeof proc.closeSession === 'function') void proc.closeSession(sid)
    if (!input.isAux && sessionKey) {
      const superseded = deps.isSuperseded(sessionKey, recorder.rec)
      if (!superseded) pool?.noteAttemptSettled(sid, sessionKey, recorder.rec, recorder.rec.accountHome)
      deps.backgroundObserver?.onAttemptSettled?.({
        sessionKey, conversationId: sid, ...(recorder.rec.accountHome !== undefined ? { accountHome: recorder.rec.accountHome } : {}),
        transport: 'acp', recording: recorder.rec, failure: result.failure, superseded, acpProcess: proc, acpSessionId: sid,
      })
    }
  }
}

async function settleEarly(deps: AttemptDeps, input: AttemptInput, slot: AttemptSlot, sid: string | null, failure: AttemptFailure, rawErrText: string, setTracker = false): Promise<RunRecording> {
  const recorder = createAttemptRecorder(deps, input.cfg, input.account, sid ?? input.binding?.conversationId, false)
  if (setTracker) recorder.setTrackerSession?.(input.sessionKey)
  try { await settleAcpOutcome({ deps, input, rec: recorder.rec, account: input.account, sid, failure, durationMs: 0, stderr: '', rawErrText, runLogText: '', silentTimeout: false }) }
  finally { recorder.stop(); slot.releaseOnce(); deps.clearInFlightPrompt(input.sessionKey, input.prompt); recorder.rec.settle(failure) }
  return recorder.rec
}

export const settleEarlyFailure = (deps: AttemptDeps, input: AttemptInput, slot: AttemptSlot, sid: string | null, failure: AttemptFailure): Promise<RunRecording> => settleEarly(deps, input, slot, sid, failure, failure.message)
export const identityFailureKind = (message: string): 'mismatch' | 'unproven' | null => IDENTITY_UNPROVEN_RE.test(message) ? 'unproven' : IDENTITY_MISMATCH_RE.test(message) ? 'mismatch' : null
export const settleIdentityFailure = (deps: AttemptDeps, input: AttemptInput, slot: AttemptSlot, sid: string | null, message: string, kind: 'mismatch' | 'unproven'): Promise<RunRecording> => settleEarlyFailure(deps, input, slot, sid, { kind: 'error', code: kind === 'unproven' ? Err.NETWORK : Err.AUTH, message })
export const settleEarlyAbort = (deps: AttemptDeps, input: AttemptInput, slot: AttemptSlot, sid: string | null, message: string): Promise<RunRecording> => settleEarly(deps, input, slot, sid, { kind: 'aborted', code: Err.AGY_ERROR, message }, '', true)
