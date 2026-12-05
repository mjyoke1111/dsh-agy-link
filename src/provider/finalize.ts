import type { Message } from '@deepseek-ai/dsh-llm'
import {
  Err, extractQuotaErrorModel, isAuthoritativeAuthError, isModelScopedQuotaFailure, isTransientBurstRateLimit,
  looksLikeHardRateLimit, parseResetDurationMs, shouldMarkAuthRequired, type RawUsage,
} from '../common/types.ts'
import { effectiveFamilyQuota, type ManagedAccount, type ModelFamily } from '../common/pool-types.ts'
import type { AccountPoolManager } from '../host/pool.ts'
import { SENT_IMAGE_IDS_MAX, type InterruptedSubagentRecord, type SessionBinding, type SessionStore } from '../host/sessions.ts'
import type { RunRecording } from '../host/recording.ts'
import type { RunOutcome } from '../host/runner.ts'
import { bindingWatermarks } from './prompt-binding.ts'
import { mergeInterruptedSubagents } from './subagent-recovery.ts'
import { confirmedPrefix, type SystemWatermarks } from './system-budget.ts'
import type { AttemptFailure } from './failure.ts'
import { parseModelNotRecognized } from './effort-policy.ts'
import type { LiveQuotaFailoverState } from './quota-failover.ts'

const RE_HARD_QUOTA_TEXT = /individual quota reached|exhausted your capacity|ai credits/i
const RE_STALE_CONV = /conversation.*(not found|invalid|not recognized|expired|does not exist)|session.*(expired|invalid)/i

export interface RunTelemetry {
  processOk: boolean; processCode: string; toolErrors: readonly string[]
  durationMs: number; model: string; tokenSpeed: ReturnType<RunRecording['speedStats']>
}

export interface FinalizeInput {
  systemWatermarks?: SystemWatermarks; acpResultUsage?: boolean; rec: RunRecording; outcome: RunOutcome
  failure: AttemptFailure | null; store: SessionStore; pool?: AccountPoolManager; account?: ManagedAccount
  family: ModelFamily; persistBinding: boolean; sessionAccountKey: string; binding?: SessionBinding
  conversationId: string | null; cwd?: string; messages: readonly Message[]; model: string; activeModel: string
  superseded: boolean; newlySentImageIds: readonly string[]; rawErrText: string; runLogText: string
  silentTimeout: boolean; sessionKey: string; quotaFailover?: LiveQuotaFailoverState | null
  cooledInLiveFamilies?: ReadonlySet<ModelFamily>; interruptedSubagents?: readonly InterruptedSubagentRecord[]
  clearNetworkStreak: (sessionKey: string) => void; dropFailoverBudget: (sessionKey: string) => void
  clearRateLimitFailover: (sessionKey: string) => void; sharesSingleEgress: () => boolean
  onRun?: (info: RunTelemetry) => void; log?: (msg: string) => void
}

export function warnWatermarkDrop(opts: {
  log?: (msg: string) => void; source: string; key: string; conversationId: string
  previousCount: number; nextCount: number; messages: readonly Message[]
}): void {
  if (!opts.log || opts.previousCount < 5 || opts.nextCount > 2) return
  const roles = opts.messages.map((m) => String((m as { role?: unknown }).role ?? '?')).join(',')
  opts.log(`[watermark-drop] ${opts.source} key=${opts.key} cid=${opts.conversationId} prev=${opts.previousCount} next=${opts.nextCount} roles=[${roles}]`)
}

export async function finalizeAttempt(input: FinalizeInput): Promise<void> {
  if (input.failure === null) applySuccess(input)
  else { rotateOnFailure(input, input.failure); persistFailureBinding(input, input.failure) }
  emitRunTelemetry(input)
}

function applySuccess(input: FinalizeInput): void {
  if (input.account && !input.cooledInLiveFamilies?.has(input.family)) input.pool?.recordSuccess(input.account.id, input.family)
  input.dropFailoverBudget(input.sessionKey)
  input.clearRateLimitFailover(input.sessionKey)
  input.clearNetworkStreak(input.sessionKey)
  if (!input.persistBinding || input.sessionAccountKey === '' || input.superseded) return
  const finalId = input.conversationId ?? input.binding?.conversationId
  if (!finalId) return
  const prevCount = Math.max(input.binding?.lastMessageCount ?? 0, input.store.get(input.sessionAccountKey)?.lastMessageCount ?? 0)
  warnWatermarkDrop({
    ...(input.log ? { log: input.log } : {}), source: 'writeSuccessBinding', key: input.sessionAccountKey,
    conversationId: finalId, previousCount: prevCount, nextCount: input.messages.length, messages: input.messages,
  })
  const previous = input.binding?.conversationId === finalId ? input.binding : undefined
  const watermarkBaseline = input.binding === undefined || input.binding.conversationId === finalId ? prevCount : 0
  const confirmed = input.rec.getResultEvent()?.ok && !input.outcome.idleGraceTerminated
  const inputTokens = confirmed ? resolveInputTokens(input, previous) : previous?.lastInputTokens
  const oldTokens = previous?.lastInputTokens ?? 0
  const compacted = oldTokens >= 40_000 && inputTokens !== undefined && inputTokens < oldTokens * 0.55
  const acknowledged = confirmed && (!input.binding || previous) ? input.systemWatermarks : undefined
  const resolvedCwd = input.binding?.cwd || input.cwd
  input.store.set(input.sessionAccountKey, {
    conversationId: finalId, lastMessageCount: Math.max(watermarkBaseline, input.messages.length),
    ...bindingWatermarks(input.messages, input.binding), updatedAt: Date.now(), model: input.activeModel,
    sentImageIds: mergeSentImageIds(input.binding?.sentImageIds, input.newlySentImageIds),
    sentSystemHash: compacted ? undefined : acknowledged?.nextSystemHash ?? previous?.sentSystemHash,
    sentSnapshotHashes: acknowledged?.nextSnapshotHashes ?? previous?.sentSnapshotHashes,
    prefixFilesExpireAt: acknowledged?.nextSystemHash ? acknowledged.nextPrefixFilesExpireAt : previous?.prefixFilesExpireAt,
    ...(typeof inputTokens === 'number' && inputTokens > 0 ? { lastInputTokens: inputTokens } : {}),
    ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
  })
}

function rotateOnFailure(input: FinalizeInput, failure: AttemptFailure): void {
  const { account, pool, family, outcome } = input
  const qf = input.quotaFailover
  const targetFamily = qf?.family ?? family
  const resetMs = parseResetDurationMs(input.rawErrText) ?? parseResetDurationMs(failure.message)
  const serverResetTime = qf?.resetTime ?? (resetMs && resetMs > 0 ? new Date(Date.now() + resetMs).toISOString() : undefined)
  const modelScoped = qf?.modelScoped === true || isModelScopedQuotaFailure(input.rawErrText) || isModelScopedQuotaFailure(failure.message)
  const transientBurst = !qf && isTransientBurstRateLimit(input.rawErrText)
  const cachedFrac = account ? effectiveFamilyQuota(account, targetFamily)?.remainingFraction : undefined
  const likelyPromptWafBare429 = !qf && !modelScoped && serverResetTime === undefined && typeof cachedFrac === 'number' && cachedFrac > 0.5 && !RE_HARD_QUOTA_TEXT.test(input.rawErrText)
  if (account && !outcome.aborted && !transientBurst && !likelyPromptWafBare429 && (looksLikeHardRateLimit(input.rawErrText) || Boolean(qf))) {
    if (modelScoped) {
      const errModel = extractQuotaErrorModel(qf?.rawErrorText ?? '') ?? extractQuotaErrorModel(input.rawErrText) ?? extractQuotaErrorModel(failure.message) ?? input.activeModel
      if (errModel && typeof pool?.recordModelFailure === 'function') pool.recordModelFailure(account.id, errModel, failure.message, serverResetTime)
    } else {
      if (!qf?.cooledInLive) pool?.recordFailure(account.id, targetFamily, failure.message, serverResetTime)
      if (qf?.crossFamily) pool?.advanceAccount(account.id, family, input.activeModel)
    }
  }
  if (account && input.silentTimeout) pool?.advanceAccount(account.id, family)
  const unrecog = failure.code === Err.ELIGIBILITY || failure.code === Err.PROCESS_EXIT || failure.code === Err.AGY_ERROR
    ? parseModelNotRecognized(failure.message ?? '') : null
  if (account && (failure.code === Err.ELIGIBILITY || unrecog !== null)) {
    const p = pool as (AccountPoolManager & { markModelUnsupported?: (id: string, model: string) => void }) | undefined
    if (unrecog && typeof p?.markModelUnsupported === 'function') p.markModelUnsupported(account.id, unrecog)
    pool?.advanceAccount(account.id, family, input.activeModel)
  }
  const sharedEgressNetwork = failure.code === Err.NETWORK && input.sharesSingleEgress()
  if (account && !outcome.aborted && !sharedEgressNetwork && (failure.code === Err.NETWORK || failure.code === Err.AUTH)) {
    pool?.advanceAccount(account.id, family)
  }
  if (account && shouldMarkAuthRequired(failure.code, failure.message)) {
    const authoritative = isAuthoritativeAuthError(input.rawErrText + ' ' + input.runLogText)
    if (failure.code === Err.AUTH && !authoritative) pool?.noteAuthFailure(account.id, failure.message)
    else pool?.markAuthRequired(account.id, failure.message)
  }
}

function persistFailureBinding(input: FinalizeInput, failure: AttemptFailure): void {
  if (!input.persistBinding || input.sessionAccountKey === '') return
  const staleConversation = failure.code === Err.AUTH || input.quotaFailover?.crossFamily === true || (failure.message !== '' && RE_STALE_CONV.test(failure.message))
  if (staleConversation) { input.store.delete(input.sessionAccountKey); return }
  if (input.superseded) return
  const finalId = input.conversationId ?? input.binding?.conversationId
  if (!finalId) return
  const interruptedTurn = failure.kind === 'aborted' || input.outcome.timedOut === true
  const inputTokens = input.binding?.conversationId === finalId ? input.binding.lastInputTokens : undefined
  const resolvedCwd = input.binding?.cwd || input.cwd
  input.store.set(input.sessionAccountKey, {
    conversationId: finalId,
    lastMessageCount: interruptedTurn ? input.messages.length : (input.binding?.lastMessageCount ?? 0),
    ...bindingWatermarks(input.messages, input.binding), updatedAt: Date.now(), model: input.activeModel,
    sentImageIds: mergeSentImageIds(input.binding?.sentImageIds, []),
    ...confirmedPrefix(input.binding, finalId),
    ...(interruptedTurn || input.binding?.interrupted === true ? { interrupted: true } : {}),
    ...(() => {
      if (!interruptedTurn && input.binding?.interrupted !== true) return {}
      const subs = mergeInterruptedSubagents(input.interruptedSubagents, input.binding?.interruptedSubagents)
      return subs.length > 0 ? { interruptedSubagents: subs } : {}
    })(),
    ...(typeof inputTokens === 'number' && inputTokens > 0 ? { lastInputTokens: inputTokens } : {}),
    ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
  })
}

function emitRunTelemetry(input: FinalizeInput): void {
  const { outcome } = input
  input.onRun?.({
    processOk: !outcome.aborted && !outcome.timedOut && !outcome.capped && outcome.code === 0,
    processCode: outcome.aborted ? 'ABORTED' : outcome.timedOut ? Err.TIMEOUT : outcome.code === 0 ? 'OK' : 'EXIT_' + String(outcome.code),
    toolErrors: input.rec.toolErrors(), durationMs: outcome.durationMs, model: input.model, tokenSpeed: input.rec.speedStats(),
  })
}

function resolveInputTokens({ rec, acpResultUsage }: FinalizeInput, binding: SessionBinding | undefined): number | undefined {
  let envelope: number | undefined
  for (let i = rec.length - 1; i >= 0; i--) {
    const ev = rec.eventAt(i)
    if (acpResultUsage && ev?.kind === 'result') envelope ??= calcPromptTokens(ev.usage)
    if (ev?.kind !== 'step' || !ev.usage) continue
    const measured = calcPromptTokens(ev.usage)
    if (measured !== undefined) return measured
  }
  return calcPromptTokens(rec.lastUsage) ?? envelope ?? binding?.lastInputTokens
}

export function calcPromptTokens(usage: RawUsage | null | undefined): number | undefined {
  if (!usage) return undefined
  const pos = (v: unknown): number => (typeof v === 'number' && v > 0 ? v : 0)
  const total = pos(usage.input_tokens) + pos(usage.cache_read_tokens) + pos(usage.cache_write_tokens)
  return total > 0 ? total : undefined
}

export function mergeSentImageIds(existing: readonly string[] | undefined, added: readonly string[], max = SENT_IMAGE_IDS_MAX): string[] {
  const out: string[] = [], seen = new Set<string>()
  for (const id of [...(existing ?? []), ...added]) {
    if (typeof id !== 'string' || !id || seen.has(id)) continue
    seen.add(id); out.push(id)
  }
  return out.length > max ? out.slice(out.length - max) : out
}
