import {
  Err, ELIGIBILITY_ERROR_HINT, extractAgyFailureBanner, HEADLESS_PERMISSION_ERROR_HINT,
  isTransientBurstRateLimit, isTransientUpstreamBanner, looksLikeAiCreditsLow, looksLikeContextWindowExceeded,
  looksLikeEligibilityFailure, looksLikeHardRateLimit, looksLikeHeadlessPermissionDenial,
  looksLikeTosViolation, looksLikeValidationRequired, type PluginConfig,
} from '../common/types.ts'

const RE_WS = /\s+/g
const brief = (s: string): string => { const f = s.trim().replace(RE_WS, ' '); return f.length > 300 ? f.slice(0, 300) + '...' : f }
const err = (code: string, message: string): AttemptFailure => ({ kind: 'error', code, message })

export interface AttemptFailure { kind: 'error' | 'aborted'; code: string; message: string; retryAfterMs?: number }

export interface FailureContext {
  cfg: PluginConfig
  outcome: { aborted: boolean; capped: boolean; timedOut: boolean; idleGraceTerminated?: boolean; code: number | null; stderrTail: string }
  parser: { stats: { sawAuthFailure: boolean; lastResultError: string | undefined; garbage: number } }
  sawAuthFailure: boolean; consumable: boolean; transportFailure: boolean; keyringJitter: boolean
  rawErrText: string; isRateLimit: boolean; silentTimeout: boolean; failureBanner?: string
}

const detailText = (c: FailureContext, fallback = ''): string =>
  c.parser.stats.lastResultError ?? (c.outcome.stderrTail !== '' ? brief(c.outcome.stderrTail) : fallback)

function classifyPolicyOrQuota(c: FailureContext): AttemptFailure | null {
  if (c.sawAuthFailure) {
    return c.transportFailure
      ? err(Err.NETWORK, 'agy could not validate its Google login over the network (transport failure'
          + (c.keyringJitter ? '; its own log shows keyring auth timing out on the network, not a sign-out' : '')
          + ', not a sign-out) — retrying on another account. ' + (c.rawErrText ? brief(c.rawErrText) : ''))
      : err(Err.AUTH, 'agy is not signed in — run /agy auth (or run agy once in a terminal) to login')
  }
  if (c.isRateLimit) {
    const bestMsg = detailText(c, 'Rate limit or quota reached')
    const aiCreditsLow = looksLikeAiCreditsLow(c.rawErrText) || looksLikeAiCreditsLow(bestMsg)
    const hard = !(!aiCreditsLow && isTransientBurstRateLimit(c.rawErrText)) && (looksLikeHardRateLimit(c.rawErrText) || aiCreditsLow)
    return err(hard ? Err.RATE_LIMIT : Err.OVERLOADED, aiCreditsLow
      ? 'Google Antigravity AI credits balance is too low: ' + bestMsg
      : hard ? 'Google Antigravity quota / rate limit reached: ' + bestMsg
        : 'Google Antigravity quota / rate limit reached (server capacity overloaded): ' + bestMsg)
  }
  const rErr = c.parser.stats.lastResultError ?? ''
  if (looksLikeContextWindowExceeded(c.rawErrText) || looksLikeContextWindowExceeded(rErr)) {
    return err(Err.CONTEXT_WINDOW_EXCEEDED, 'Google Antigravity context window exceeded: ' + detailText(c, 'Prompt exceeds context window limit'))
  }
  if (!c.transportFailure && (looksLikeEligibilityFailure(c.rawErrText) || looksLikeEligibilityFailure(rErr))) {
    const d = detailText(c)
    return err(Err.ELIGIBILITY, ELIGIBILITY_ERROR_HINT + (d ? ` (${d})` : ''))
  }
  if (!c.transportFailure && (looksLikeTosViolation(c.rawErrText) || looksLikeTosViolation(rErr))) {
    return err(Err.AGY_ERROR, 'Google Antigravity account suspended (TOS_VIOLATION): ' + detailText(c, brief(c.rawErrText)))
  }
  if (!c.transportFailure && (looksLikeValidationRequired(c.rawErrText) || looksLikeValidationRequired(rErr))) {
    return err(Err.AGY_ERROR, 'Google Antigravity account requires verification (VALIDATION_REQUIRED): ' + detailText(c, brief(c.rawErrText)))
  }
  if (looksLikeHeadlessPermissionDenial(c.rawErrText) || looksLikeHeadlessPermissionDenial(rErr)) {
    const d = detailText(c)
    return err(Err.AGY_ERROR, HEADLESS_PERMISSION_ERROR_HINT + (d ? ` (${d})` : ''))
  }
  return null
}

function classifyExitOrFallback(c: FailureContext): AttemptFailure {
  const banner = c.failureBanner ?? extractAgyFailureBanner(c.rawErrText)
  if (c.outcome.code !== 0) {
    const detail = detailText(c, brief(c.rawErrText))
    if (c.transportFailure) return err(Err.NETWORK, 'agy hit a network error while talking to Google — the automatic retry usually succeeds. ' + (detail || brief(c.rawErrText)))
    if (banner !== undefined && !isTransientUpstreamBanner(banner)) return err(Err.AGY_ERROR, brief(banner))
    return err(Err.PROCESS_EXIT, `agy exited with code ${c.outcome.code}${detail ? ': ' + detail : ''}`)
  }
  if (c.transportFailure) return err(Err.NETWORK, 'agy hit a network error while talking to Google — the automatic retry usually succeeds. ' + brief(c.rawErrText))
  if (c.parser.stats.lastResultError) return err(Err.AGY_ERROR, 'agy reported an error: ' + c.parser.stats.lastResultError)
  if (banner !== undefined) {
    return isTransientUpstreamBanner(banner)
      ? err(Err.PROCESS_EXIT, 'agy ended with upstream error banner: ' + brief(banner))
      : err(Err.AGY_ERROR, brief(banner))
  }
  return err(Err.INVALID_OUTPUT, `agy produced no result event (${c.parser.stats.garbage} unparseable lines)`)
}

export function classifyFailure(c: FailureContext): AttemptFailure | null {
  if (c.outcome.aborted) return { kind: 'aborted', code: 'ABORTED', message: 'agy run aborted by caller' }
  if (c.outcome.capped) return err(Err.TIMEOUT, `agy turn exceeded maxTurnMinutes (${c.cfg.maxTurnMinutes} min) — the agy process tree was terminated. Re-send to continue.`)
  if (c.outcome.timedOut) {
    return err(Err.TIMEOUT, `agy run was idle for ${c.cfg.timeoutMs}ms without output${c.silentTimeout ? ' — agy never emitted a single event; it is likely unable to reach Google (check proxy/network).' : ''}`)
  }
  if (c.outcome.idleGraceTerminated || c.consumable) return null
  return classifyPolicyOrQuota(c) ?? classifyExitOrFallback(c)
}
