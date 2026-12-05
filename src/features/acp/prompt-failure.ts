import type { ModelFamily } from '../../common/pool-types.ts'
import { Err, isTransportFailure, looksLikeAuthFailure, looksLikeAuthVerificationJitter, looksLikeRateLimit, networkRetryDelayMs } from '../../common/types.ts'
import { StreamJsonParser } from '../../host/parser.ts'
import type { RunRecording } from '../../host/recording.ts'
import type { RunOutcome } from '../../host/runner.ts'
import type { AttemptDeps, AttemptInput } from '../../provider/attempt.ts'
import { classifyFailure } from '../../provider/failure.ts'
import type { LiveQuotaFailoverState } from '../../provider/quota-failover.ts'
import type { AcpPromptOutcome } from './settle.ts'

const TIMED_OUT_RE = /timed out/i
const ABORTED_RE = /aborted|cancelled|canceled/i

export interface PromptFailureInput {
  cfg: AttemptInput['cfg']; deps: AttemptDeps; input: AttemptInput; rec: RunRecording
  err: unknown; stderrText: string; logText: string; quotaFailover: LiveQuotaFailoverState | null
  quotaCancelled: boolean; emittedAny: boolean; sawRealOutput: boolean
  cooledInLiveFamilies: ReadonlySet<ModelFamily>; startedAt: number; failureBanner?: string
}

function joinUniqueErrParts(parts: readonly (string | undefined)[]): string {
  const out: string[] = []
  let accLower = ''
  for (const raw of parts) {
    const text = raw?.trim()
    if (!text) continue
    const lower = text.toLowerCase()
    if (accLower.includes(lower)) continue
    out.push(text)
    accLower = accLower ? `${accLower} ${lower}` : lower
  }
  return out.join(' ')
}

export function buildPromptFailure(opts: PromptFailureInput): AcpPromptOutcome {
  const { cfg, deps, input, rec, stderrText: errText, logText, quotaFailover: liveQf } = opts
  const msg = opts.err instanceof Error ? opts.err.message : String(opts.err)
  const rawErrText = joinUniqueErrParts([msg, errText, liveQf?.rawErrorText])
  const timedOut = liveQf === null && TIMED_OUT_RE.test(msg)
  const aborted = !opts.quotaCancelled && liveQf === null && (Boolean(input.signal?.aborted) || rec.isAbortRequested || ABORTED_RE.test(msg))
  const outcome: RunOutcome = {
    code: 1, signal: null, timedOut, aborted, capped: false, stdout: '',
    stderrTail: errText !== '' ? errText : msg.trim(), durationMs: Date.now() - opts.startedAt,
  }
  const transport = isTransportFailure({ rawErrText, authFailureText: '', stderrTail: errText, stdoutHead: '', runLogText: logText })
  const keyringJitter = looksLikeAuthVerificationJitter(`${errText} ${logText}`)
  const silentTimeout = timedOut && !opts.emittedAny
  const failure = classifyFailure({
    cfg, outcome, parser: new StreamJsonParser(), sawAuthFailure: looksLikeAuthFailure(rawErrText),
    consumable: false, transportFailure: transport, keyringJitter, rawErrText,
    isRateLimit: looksLikeRateLimit(rawErrText), silentTimeout,
    ...(opts.failureBanner !== undefined ? { failureBanner: opts.failureBanner } : {}),
  }) ?? { kind: aborted ? 'aborted' : 'error', code: Err.AGY_ERROR, message: msg }
  if ((transport || failure.code === Err.OVERLOADED) && failure.retryAfterMs === undefined) {
    failure.retryAfterMs = networkRetryDelayMs(deps.noteNetworkFailure(input.sessionKey))
  }
  return {
    failure, durationMs: outcome.durationMs, stderr: errText, rawErrText, runLogText: logText,
    silentTimeout, outcomeOverride: outcome, quotaFailover: liveQf,
    cooledInLiveFamilies: opts.cooledInLiveFamilies, empty: !opts.sawRealOutput, keyringJitter,
  }
}
