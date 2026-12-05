import {
  extractAgyFailureBanner, extractQuotaErrorModel, isHardQuotaResultError, isNonConsumableResultError,
  isTransientBurstRateLimit, isTransientUpstreamBanner, isTransportFailure, looksLikeAuthFailure,
  looksLikeEligibilityFailure, looksLikeHardRateLimit, looksLikeNetworkError, isModelScopedQuotaFailure,
  looksLikeTosViolation, parseResetDurationMs, shouldMarkAuthRequired,
} from '../common/types.ts'
import { modelFamilyOf, type ManagedAccount, type ModelFamily } from '../common/pool-types.ts'
import { parseModelNotRecognized } from '../provider/effort-policy.ts'
import type { AccountPoolManager } from './pool.ts'
import type { SlotUnavailableError } from './credential-slot.ts'

export type SettlementPool = Pick<AccountPoolManager, 'markAuthRequired' | 'recordFailure' | 'advanceAccount' | 'noteAuthFailure'> & Partial<Pick<AccountPoolManager, 'markModelUnsupported' | 'recordModelFailure'>>
export interface RunFailureFacts { rawErr: string; resultText: string; resultOk: boolean | null; resultError?: string; text: string; sawAuthFailure?: boolean; effortRefusedModel?: string | null }
export type RunFailure =
  | { kind: 'tos'; error: string } | { kind: 'effort'; refusedModel: string } | { kind: 'quota'; error: string }
  | { kind: 'model_unsupported'; error: string } | { kind: 'eligibility'; error: string } | { kind: 'auth'; error: string }
  | { kind: 'transient'; error: string } | { kind: 'non_consumable'; error: string }
export const NOT_SIGNED_IN_ERROR = 'agy is not signed in — run /agy auth'

export function settleRunFailure(pool: SettlementPool | undefined, account: ManagedAccount | undefined, family: ModelFamily, model: string | undefined, facts: RunFailureFacts): RunFailure | null {
  const { rawErr, resultText, resultOk, resultError, text } = facts
  if (looksLikeTosViolation(rawErr) || looksLikeTosViolation(resultText)) {
    if (pool && account) pool.markAuthRequired(account.id, rawErr || resultText)
    return { kind: 'tos', error: rawErr || resultText || 'TOS_VIOLATION' }
  }
  if (facts.effortRefusedModel != null) return { kind: 'effort', refusedModel: facts.effortRefusedModel }
  if (isHardQuotaResultError(resultOk !== false, resultError, resultText) || (looksLikeHardRateLimit(rawErr) && !isTransientBurstRateLimit(rawErr))) {
    const errModel = extractQuotaErrorModel(rawErr), modelFam = errModel ? modelFamilyOf(errModel) : undefined
    const targetFam: ModelFamily = modelFam && modelFam !== 'unknown' ? modelFam : family
    const resetMs = parseResetDurationMs(rawErr), resetIso = resetMs && resetMs > 0 ? new Date(Date.now() + resetMs).toISOString() : undefined
    if (pool && account) {
      if (isModelScopedQuotaFailure(rawErr)) { const bm = errModel || model; if (bm && typeof pool.recordModelFailure === 'function') pool.recordModelFailure(account.id, bm, rawErr || 'model quota exhausted', resetIso) }
      else { pool.recordFailure(account.id, targetFam, rawErr || 'quota exhausted', resetIso); if (targetFam !== family) pool.advanceAccount(account.id, family, model) }
    }
    return { kind: 'quota', error: rawErr || 'Antigravity quota / rate limit reached' }
  }
  if (rawErr && (!text || resultOk === false)) {
    const badModel = parseModelNotRecognized(rawErr)
    if (badModel !== null && pool && account) { pool.markModelUnsupported?.(account.id, badModel); pool.advanceAccount(account.id, family, model); return { kind: 'model_unsupported', error: rawErr } }
  }
  const banner = extractAgyFailureBanner(resultText) ?? extractAgyFailureBanner(text)
  const nonConsumable = isNonConsumableResultError(resultOk !== false, resultError, resultText) || banner !== undefined
  if (nonConsumable || !text) {
    if (looksLikeEligibilityFailure(rawErr)) { if (pool && account) pool.advanceAccount(account.id, family, model); return { kind: 'eligibility', error: rawErr } }
    if (looksLikeAuthFailure(rawErr) || facts.sawAuthFailure === true) {
      if (pool && account && shouldMarkAuthRequired('AUTH', rawErr)) { pool.noteAuthFailure(account.id, rawErr); pool.advanceAccount(account.id, family, model) }
      return { kind: 'auth', error: NOT_SIGNED_IN_ERROR }
    }
    if (isTransportFailure({ rawErrText: rawErr, authFailureText: '', stderrTail: rawErr, stdoutHead: '', runLogText: '' }) || looksLikeNetworkError(rawErr)) {
      return { kind: 'transient', error: rawErr || resultError || resultText || 'network/transport error' }
    }
    if (nonConsumable) { const msg = banner ?? (rawErr || resultText); return { kind: isTransientUpstreamBanner(msg) ? 'transient' : 'non_consumable', error: msg } }
  }
  return null
}

export function settleSlotUnavailable(pool: SettlementPool, account: ManagedAccount, family: ModelFamily, model: string | undefined, err: SlotUnavailableError): void {
  if (err.target !== 'primary' || Boolean(account.systemHome) || !account.dir) pool.markAuthRequired(account.id, err.message)
  else pool.advanceAccount(account.id, family, model)
}
