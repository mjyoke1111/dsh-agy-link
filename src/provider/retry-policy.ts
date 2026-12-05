import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { modelFamilyOf } from '../common/pool-types.ts'
import type { AgyGenerateOptions } from '../common/protocol.ts'
import { Err, looksLikeTosViolation, NETWORK_RETRY_DELAYS_MS } from '../common/types.ts'
import type { AccountPoolManager } from '../host/pool.ts'
import { pickAuxFallbackCandidate } from './account-selection.ts'
import { parseEffortUnsupported, parseModelNotRecognized } from './effort-policy.ts'

const BASE_RETRYABLE_CODES: readonly string[] = [
  Err.TIMEOUT, Err.PROCESS_EXIT, Err.INVALID_OUTPUT, Err.RATE_LIMIT, Err.ELIGIBILITY, Err.NETWORK, Err.OVERLOADED,
]
const REVIVABLE_FAILURE_CODES: ReadonlySet<string> = new Set([Err.TIMEOUT, Err.PROCESS_EXIT, Err.INVALID_OUTPUT])
const AUX_RETRY_CODES: ReadonlySet<string> = new Set([Err.RATE_LIMIT, Err.ELIGIBILITY, Err.AUTH])
const AUX_FALLBACK_CODES: ReadonlySet<string> = new Set([Err.RATE_LIMIT, Err.ELIGIBILITY, Err.AUTH, Err.OVERLOADED])

export function providerRetryPolicyFor(pool: AccountPoolManager | undefined) {
  const enabledAccounts = (pool?.getAccounts() ?? []).filter((a) => a.enabled).length
  const retryableCodes = enabledAccounts >= 2 ? [...BASE_RETRYABLE_CODES, Err.AUTH] : [...BASE_RETRYABLE_CODES]
  const poolHops = Math.min(Math.max(1, enabledAccounts - 1), 16)
  return {
    mode: 'normal' as const,
    maxRetries: Math.max(poolHops, NETWORK_RETRY_DELAYS_MS.length),
    retryableCodes, initialDelayMs: 2_000, maxDelayMs: 45_000, jitterRatio: 0.1,
  }
}

export function isRevivableFailure(code: string | undefined): boolean {
  return code !== undefined && REVIVABLE_FAILURE_CODES.has(code)
}

export interface EffortRetryDeps {
  streamAttempt: (options: AgyGenerateOptions, suppressEffort: boolean) => AsyncIterable<StreamChunk>
  learnEffortUnsupported: (model: string) => void
  catalogAdvertisesEffort?: (model: string) => boolean
  onModelUnsupported?: (model: string) => void
  pool?: AccountPoolManager
  defaultModel?: () => string
}

const isAuxCall = (o: AgyGenerateOptions): boolean =>
  ((o.purpose as string | undefined) ?? 'chat') !== 'chat' || (typeof o.system === 'string' && o.system.includes('REVIEW_POLICY'))

const isAuxModelFallbackPurpose = (o: AgyGenerateOptions): boolean =>
  o.purpose === 'compaction' || o.purpose === 'session-title'

function canFallbackAuxModel(
  deps: EffortRetryDeps, options: AgyGenerateOptions, emitted: boolean,
  finish: StreamChunk & { type: 'finish' }, used: number, rawMsg: string,
): { activeModel: string } | null {
  if (!isAuxModelFallbackPurpose(options) || emitted || options.signal?.aborted || used >= 2 || finish.reason.kind !== 'error' || looksLikeTosViolation(rawMsg) || !deps.pool) return null
  const code = (finish.reason as { failure?: { code?: string } }).failure?.code
  if (!code || !AUX_FALLBACK_CODES.has(code)) return null
  const model = options.model || deps.defaultModel?.() || 'gemini'
  const fb = pickAuxFallbackCandidate(deps.pool, modelFamilyOf(model), model)
  return fb ? { activeModel: fb.activeModel } : null
}

function canRetryAuxQuota(
  deps: EffortRetryDeps, options: AgyGenerateOptions, emitted: boolean,
  finish: StreamChunk & { type: 'finish' }, quotaHops: number, rawMsg: string,
): boolean {
  if (!isAuxCall(options) || emitted || options.signal?.aborted || finish.reason.kind !== 'error' || looksLikeTosViolation(rawMsg) || !deps.pool) return false
  const code = (finish.reason as { failure?: { code?: string } }).failure?.code
  if (!code || !AUX_RETRY_CODES.has(code)) return false
  const maxHops = Math.min(Math.max(0, deps.pool.getAccounts().filter((a) => a.enabled).length - 1), 16)
  if (quotaHops >= maxHops) return false
  const model = options.model || deps.defaultModel?.() || 'gemini'
  return deps.pool.selectAccount(modelFamilyOf(model), model) !== null
}

export async function* streamWithEffortRetry(deps: EffortRetryDeps, options: AgyGenerateOptions): AsyncIterable<StreamChunk> {
  let suppressEffort = false, effortSelfHealed = false, modelSelfHealed = false, quotaHops = 0, auxModelFallbacksUsed = 0
  let currentOptions = options
  const isAux = isAuxCall(options)
  const maxAuxHops = deps.pool ? Math.min(Math.max(0, deps.pool.getAccounts().filter((a) => a.enabled).length - 1), 16) : 0
  for (;;) {
    let emitted = false
    const bufferAux = isAux && (quotaHops < maxAuxHops || (isAuxModelFallbackPurpose(currentOptions) && auxModelFallbacksUsed < 2))
    const buffered: StreamChunk[] = [], telemetry: StreamChunk[] = []
    let finish: (StreamChunk & { type: 'finish' }) | null = null
    for await (const chunk of deps.streamAttempt(currentOptions, suppressEffort)) {
      if (chunk.type === 'finish') { finish = chunk; continue }
      if (chunk.type === 'usage') { telemetry.push(chunk); continue }
      if (bufferAux) { buffered.push(chunk); continue }
      emitted = true; yield chunk
    }
    if (finish === null) { for (const c of buffered) yield c; for (const c of telemetry) yield c; return }
    if (!emitted && finish.reason.kind === 'error') {
      const rawMsg = String((finish.reason as { failure?: { message?: string } }).failure?.message ?? '')
      if (buffered.length === 0) {
        const refused = parseEffortUnsupported(rawMsg)
        if (!effortSelfHealed && refused !== null) {
          effortSelfHealed = true; suppressEffort = true
          if (deps.catalogAdvertisesEffort?.(refused) !== true) deps.learnEffortUnsupported(refused)
          continue
        }
        const unrecog = parseModelNotRecognized(rawMsg)
        if (!modelSelfHealed && unrecog !== null) {
          modelSelfHealed = true
          if (deps.onModelUnsupported) { deps.onModelUnsupported(unrecog); continue }
          if (deps.pool && deps.pool.selectAccount(modelFamilyOf(unrecog), unrecog) !== null) continue
        }
      }
      if (canRetryAuxQuota(deps, currentOptions, emitted, finish, quotaHops, rawMsg)) { quotaHops++; continue }
      const auxModelFb = canFallbackAuxModel(deps, currentOptions, emitted, finish, auxModelFallbacksUsed, rawMsg)
      if (auxModelFb !== null) { auxModelFallbacksUsed++; currentOptions = { ...currentOptions, model: auxModelFb.activeModel }; continue }
    }
    for (const c of buffered) yield c
    for (const c of telemetry) yield c
    yield finish
    return
  }
}
