import {
  extractQuotaErrorModel, isImageModelId, isModelScopedQuotaFailure, isModelScopedQuotaTool,
  isTransientBurstRateLimit, looksLikeHardRateLimit, looksLikeTosViolation, parseResetDurationMs, type AgyEvent,
} from '../common/types.ts'
import { PREFERRED_IMAGE_QUOTA_MODEL } from '../common/model-lineup.ts'
import { modelFamilyOf, sharedArgonPeerFamily, type ManagedAccount, type ModelFamily } from '../common/pool-types.ts'
import type { AccountPoolManager } from '../host/pool.ts'
import { unwrapMcpTool } from '../host/mirror-tool.ts'
import type { SubagentQuotaExhaustedInfo } from '../features/subagent/tracker.ts'

export interface LiveQuotaFailoverState {
  family: ModelFamily; crossFamily: boolean; errorText: string; rawErrorText: string
  resetTime?: string; cooledInLive: boolean; modelScoped?: boolean
}

export interface LiveQuotaContext {
  pool?: AccountPoolManager; account?: ManagedAccount; inputFamily: ModelFamily
  activeModel: string; emitNotice: (stepKey: string, text: string) => void; onTriggerKill: () => void
}

export interface LiveQuotaController {
  handleQuotaExhausted: (info: SubagentQuotaExhaustedInfo) => void
  failoverState: () => LiveQuotaFailoverState | null
  cooledFamilies: () => ReadonlySet<ModelFamily>
}

const DIRECT_QUOTA_TOOLS = new Set(['generate_image', 'invoke_subagent', 'swarm', 'run_workflow'])

export function isDirectToolQuotaExhausted(ev: AgyEvent): { toolName: string; errorText: string; modelScoped: boolean } | null {
  if (ev.kind !== 'step' || ev.stepKind !== 'tool' || !ev.tool || (ev.state !== 'ERROR' && !ev.tool.error)) return null
  const { tool } = unwrapMcpTool(ev.tool.name, ev.tool.args)
  if (!DIRECT_QUOTA_TOOLS.has(tool)) return null
  const err = [ev.tool.error, typeof ev.tool.output === 'string' ? ev.tool.output : ''].filter(Boolean).join(' ').trim()
  if (!err || !looksLikeHardRateLimit(err) || isTransientBurstRateLimit(err) || looksLikeTosViolation(err)) return null
  return { toolName: tool, errorText: err, modelScoped: isModelScopedQuotaTool(tool) || isModelScopedQuotaFailure(err) }
}

export function findAlternativeAccount(
  pool: AccountPoolManager, currentAccountId: string, inputFamily: ModelFamily, activeModel: string, exhaustedFamily: ModelFamily,
): ManagedAccount | undefined {
  const now = Date.now()
  return pool.getAccounts().find((alt) => {
    if (alt.id === currentAccountId) return false
    const mainOk = typeof pool.isAccountEligibleForModel === 'function'
      ? pool.isAccountEligibleForModel(alt, inputFamily, activeModel, now) : pool.isAccountEligible(alt, inputFamily, now)
    return mainOk && (exhaustedFamily === inputFamily || pool.isAccountEligible(alt, exhaustedFamily, now))
  })
}

export function createLiveQuotaController(ctx: LiveQuotaContext): LiveQuotaController {
  const cooled = new Set<ModelFamily>(), cooledModels = new Set<string>()
  let state: LiveQuotaFailoverState | null = null, triggeredKill = false

  const handleQuotaExhausted = (info: SubagentQuotaExhaustedInfo): void => {
    const raw = info.errorText.trim()
    if (!raw || isTransientBurstRateLimit(raw) || looksLikeTosViolation(raw)) return
    const detectedModel = info.model ?? extractQuotaErrorModel(raw)
    const modelScoped = info.modelScoped === true || isModelScopedQuotaFailure(raw) || isImageModelId(detectedModel)
    const modelFam = detectedModel ? modelFamilyOf(detectedModel) : undefined
    const targetFamily: ModelFamily = modelFam && modelFam !== 'unknown' ? modelFam : ctx.inputFamily
    const resetMs = info.resetMs ?? parseResetDurationMs(raw)
    const resetTime = resetMs && resetMs > 0 ? new Date(Date.now() + resetMs).toISOString() : undefined
    const accTag = ctx.account?.id ?? 'none'

    if (modelScoped) {
      const bucket = detectedModel ?? info.model ?? '', key = bucket || 'model'
      if (!cooledModels.has(key)) {
        cooledModels.add(key)
        if (ctx.account && ctx.pool && bucket) ctx.pool.recordModelFailure(ctx.account.id, bucket, raw, resetTime)
        ctx.emitNotice(`live-quota-model-${accTag}-${key}`, `[agy] Quota exhausted for ${bucket || 'the current model'}; pausing only this model — other models and accounts are unaffected.\n`)
      }
      return
    }
    let cooledNow = false
    if (ctx.account && ctx.pool && !cooled.has(targetFamily)) {
      cooled.add(targetFamily)
      const peer = sharedArgonPeerFamily(ctx.account, targetFamily)
      if (peer) cooled.add(peer)
      ctx.pool.recordFailure(ctx.account.id, targetFamily, raw, resetTime)
      cooledNow = true
    }
    const cooledInLive = cooledNow || cooled.has(targetFamily)
    const alt = ctx.account && ctx.pool ? findAlternativeAccount(ctx.pool, ctx.account.id, ctx.inputFamily, ctx.activeModel, targetFamily) : undefined
    const isParentLoop = info.source === 'parent-retry-loop'
    const subject = isParentLoop ? 'Main session' : (info.role ? `Subagent (${info.role})` : 'Subagent/tool')

    if ((alt || isParentLoop) && !triggeredKill) {
      triggeredKill = true
      state = {
        family: targetFamily, crossFamily: Boolean(alt && targetFamily !== ctx.inputFamily),
        errorText: raw.slice(0, 300), rawErrorText: raw, cooledInLive,
        ...(resetTime !== undefined ? { resetTime } : {}),
      }
      ctx.emitNotice(
        alt ? `live-quota-switch-${accTag}-${targetFamily}` : `live-quota-loop-${accTag}-${targetFamily}`,
        alt ? `[agy] ${subject} quota exhausted; automatically switching to available account ${alt.alias || alt.id}...\n`
          : `[agy] ${subject} repeatedly hit hard quota limits with no other available accounts; stopping retries early.\n`,
      )
      ctx.onTriggerKill()
    } else if (!alt) {
      ctx.emitNotice(`live-quota-none-${accTag}-${targetFamily}`, `[agy] ${subject} quota exhausted; no other available accounts to switch to.\n`)
    }
  }
  return { handleQuotaExhausted, failoverState: () => state, cooledFamilies: () => cooled }
}

export function reportDirectToolQuota(quotaCtrl: LiveQuotaController | null, ev: AgyEvent): void {
  if (!quotaCtrl) return
  const direct = isDirectToolQuotaExhausted(ev)
  if (!direct) return
  const m = extractQuotaErrorModel(direct.errorText) ?? (direct.toolName === 'generate_image' ? PREFERRED_IMAGE_QUOTA_MODEL : undefined)
  const r = parseResetDurationMs(direct.errorText)
  quotaCtrl.handleQuotaExhausted({
    source: 'tool-step', errorText: direct.errorText,
    ...(direct.modelScoped ? { modelScoped: true } : {}),
    ...(m ? { model: m } : {}), ...(r !== undefined ? { resetMs: r } : {}),
  })
}

export function poolQuotaHopsFor(pool: AccountPoolManager | undefined): number {
  return pool ? Math.min(Math.max(0, pool.getAccounts().filter((a) => a.enabled).length - 1), 16) : 0
}

export function createPoolQuotaHooks(pool: AccountPoolManager) {
  return {
    poolQuotaHops: (): number => poolQuotaHopsFor(pool),
    onQuotaExhausted: (accountId: string | undefined, model: string, errorText: string, quotaModel?: string): boolean => {
      const errModel = extractQuotaErrorModel(errorText) || model
      const errFam = modelFamilyOf(errModel), mainFam = modelFamilyOf(model)
      const targetFam = errFam !== 'unknown' ? errFam : mainFam
      const resetMs = parseResetDurationMs(errorText)
      const resetTime = resetMs && resetMs > 0 ? new Date(Date.now() + resetMs).toISOString() : undefined
      const trimmedQuotaModel = (quotaModel ?? '').trim()
      const modelScoped = trimmedQuotaModel !== '' || isModelScopedQuotaFailure(errorText) || isImageModelId(errModel)
      if (accountId) {
        if (modelScoped) pool.recordModelFailure(accountId, trimmedQuotaModel || errModel, errorText, resetTime)
        else pool.recordFailure(accountId, targetFam, errorText, resetTime)
        if (targetFam !== mainFam) pool.advanceAccount(accountId, mainFam, model)
      }
      return pool.findAccount(mainFam, model, quotaModel) !== null
    },
    onModelSuccess: (accountId: string, quotaModel: string): void => { pool.recordModelSuccess(accountId, quotaModel) },
  }
}
