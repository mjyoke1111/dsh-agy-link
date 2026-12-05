import { LlmError } from '@deepseek-ai/dsh-llm'
import { Err, type PluginConfig } from '../common/types.ts'
import { modelFamilyOf, resolveFamilyPinnedId, sharedArgonPeerFamily, type ManagedAccount, type ModelFamily } from '../common/pool-types.ts'
import { PREFERRED_CLAUDE, PREFERRED_GEMINI_ARGON, PREFERRED_GEMINI_HYDROGEN, PREFERRED_OPENAI } from '../common/model-lineup.ts'
import { resolveModelSlug } from '../domain/models/parse.ts'
import { isModelQuotaClear, resolveEligibleActiveAccountId } from '../domain/accounts/selection.ts'
import type { AccountPoolManager } from '../host/pool.ts'
import type { SessionStore } from '../host/sessions.ts'

const MODEL_HEAL_TIMEOUT_MS = 20_000
const SAME_FAMILY_FALLBACK: Partial<Record<ModelFamily, readonly string[]>> = {
  google: [PREFERRED_GEMINI_HYDROGEN, PREFERRED_GEMINI_ARGON],
  argon: [PREFERRED_GEMINI_HYDROGEN, PREFERRED_GEMINI_ARGON],
  anthropic: [PREFERRED_CLAUDE],
  openai: [PREFERRED_OPENAI],
}
const CROSS_FAMILY_MODEL: Partial<Record<ModelFamily, string>> = {
  google: PREFERRED_GEMINI_HYDROGEN, anthropic: PREFERRED_CLAUDE, openai: PREFERRED_OPENAI,
}
const CROSS_FAMILIES: readonly ModelFamily[] = ['google', 'anthropic', 'openai']

export interface AccountSelectionDeps {
  pool?: AccountPoolManager
  store: SessionStore
  syncSessionModel?: (sessionId: string, model: string, effort?: string) => void
  refreshQuota?: () => Promise<void>
  poolWaitNotice?: (countdownMs: number, capMs: number) => void
}

export interface AccountSelectionInput {
  deps: AccountSelectionDeps; cfg: PluginConfig; model: string; isAux: boolean; sessionKey: string
  reasoningEffort?: string; quotaModel?: string; avoidAccountIds?: readonly string[]
  allowAuxModelFallback?: boolean; signal?: AbortSignal
}

export interface AccountSelectionResult { account: ManagedAccount | undefined; family: ModelFamily; activeModel: string }

function pruneDeletedSessionBindings(deps: AccountSelectionDeps, sessionKey: string): void {
  const pool = deps.pool
  if (!pool || !sessionKey) return
  const prefix = `${sessionKey}:`
  for (const k of Object.keys(deps.store.all())) {
    if (k.startsWith(prefix) && pool.getAccount(k.slice(prefix.length)) === undefined) deps.store.delete(k)
  }
}

export function stickyAccount(deps: AccountSelectionDeps, family: ModelFamily, sessionKey: string, model?: string): ManagedAccount | undefined {
  const pool = deps.pool
  if (!pool || !sessionKey) return undefined
  const poolData = pool.getPoolData()
  const familyPinAt = Math.max(poolData.manualPinAt ?? 0, poolData.manualPinAtByFamily?.[family] ?? 0)
  const prefix = `${sessionKey}:`
  let mostRecent: ManagedAccount | undefined, latestUpdated = -1
  for (const [k, b] of Object.entries(deps.store.all())) {
    if (!k.startsWith(prefix)) continue
    const boundAcc = pool.getAccount(k.slice(prefix.length))
    if (!boundAcc) { deps.store.delete(k); continue }
    const peerFam = sharedArgonPeerFamily(boundAcc, family)
    if (b.model?.trim()) {
      const bFam = modelFamilyOf(b.model)
      if (bFam !== family && bFam !== peerFam) continue
    }
    const effectivePinAt = Math.max(familyPinAt, peerFam ? (poolData.manualPinAtByFamily?.[peerFam] ?? 0) : 0)
    if (effectivePinAt > 0 && b.updatedAt < effectivePinAt) continue
    if (b.updatedAt > latestUpdated) { mostRecent = boundAcc; latestUpdated = b.updatedAt }
  }
  if (!mostRecent) return undefined
  const eligible = typeof pool.isAccountEligibleForModel === 'function'
    ? pool.isAccountEligibleForModel(mostRecent, family, model) : pool.isAccountEligible(mostRecent, family)
  if (!eligible) return undefined
  const accounts = typeof pool.getAccounts === 'function' ? pool.getAccounts() : []
  const expectedId = accounts.length > 0
    ? resolveEligibleActiveAccountId(accounts, poolData.activeAccountIds, family, pool, Date.now(), model)
    : (resolveFamilyPinnedId(accounts, poolData.activeAccountIds, family) ?? (family === 'google' ? poolData.lastActiveAccountId : undefined))
  return expectedId !== undefined && mostRecent.id !== expectedId ? undefined : mostRecent
}

export function pickAuxFallbackCandidate(pool: AccountPoolManager, preferredFamily: ModelFamily, requestedModel: string): { account: ManagedAccount; family: ModelFamily; activeModel: string } | null {
  const reqSlug = resolveModelSlug(requestedModel)
  const seen = new Set<string>(reqSlug ? [reqSlug] : [])
  const ordered = [...(SAME_FAMILY_FALLBACK[preferredFamily] ?? []), PREFERRED_GEMINI_HYDROGEN, PREFERRED_CLAUDE, PREFERRED_OPENAI]
  for (const cand of ordered) {
    const slug = resolveModelSlug(cand)
    if (!slug || seen.has(slug)) continue
    seen.add(slug)
    const fam = modelFamilyOf(slug)
    const acc = pool.selectAccount(fam, slug)
    if (acc) return { account: acc, family: fam, activeModel: slug }
  }
  return null
}

function crossFamilyFallback(pool: AccountPoolManager, family: ModelFamily): { account: ManagedAccount; family: ModelFamily; activeModel: string } | null {
  for (const fbFam of CROSS_FAMILIES) {
    if (fbFam === family) continue
    const fbAcc = pool.selectAccount(fbFam)
    if (fbAcc) return { account: fbAcc, family: fbFam, activeModel: CROSS_FAMILY_MODEL[fbFam] ?? '' }
  }
  return null
}

function resetDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new LlmError('aborted while waiting for the Antigravity pool reset', 'ABORTED'))
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(new LlmError('aborted while waiting for the Antigravity pool reset', 'ABORTED')) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function resetCanUnblockPool(pool: AccountPoolManager, family: ModelFamily, model: string): boolean {
  if (typeof pool.explainIneligibility !== 'function') return true
  const accounts = pool.getAccounts().filter((a) => a.enabled)
  if (accounts.length === 0) return false
  const now = Date.now()
  return accounts.every((a) => {
    const r = pool.explainIneligibility?.(a, family, now, model) ?? null
    return r === 'cooldown' || r === 'quota' || r === null
  })
}

async function waitForPoolReset(
  deps: AccountSelectionDeps, pool: AccountPoolManager, family: ModelFamily, model: string,
  pick: () => ManagedAccount | undefined, capMs: number, signal?: AbortSignal,
): Promise<ManagedAccount | undefined> {
  if (!(capMs > 0) || !resetCanUnblockPool(pool, family, model)) return undefined
  const deadline = Date.now() + capMs
  const countdownNow = () => pool.getEarliestAvailableCountdown?.(family) ?? pool.getEarliestResetCountdown(family)
  for (;;) {
    const countdown = countdownNow()
    if (countdown === null || countdown <= 0) return pick()
    if (countdown > deadline - Date.now()) return undefined
    deps.poolWaitNotice?.(countdown, capMs)
    await resetDelay(countdown + 250, signal)
    const account = pick()
    if (account !== undefined) return account
    const after = countdownNow()
    if (after !== null && after >= countdown) return undefined
  }
}

async function healStaleModelSnapshot(deps: AccountSelectionDeps, pool: AccountPoolManager, family: ModelFamily, model: string): Promise<ManagedAccount | undefined> {
  if (!deps.refreshQuota || !model) return undefined
  const enabled = pool.getAccounts().filter((a) => a.enabled)
  if (enabled.length === 0) return undefined
  const now = Date.now()
  if (!enabled.every((a) => (pool.explainIneligibility?.(a, family, now, model) ?? null) === 'model-unsupported')) return undefined
  try {
    await Promise.race([deps.refreshQuota(), new Promise<void>((r) => { const t = setTimeout(r, MODEL_HEAL_TIMEOUT_MS); t.unref?.() })])
  } catch { return undefined }
  return pool.selectAccount(family, model) ?? undefined
}

function unavailableError(pool: AccountPoolManager, family: ModelFamily, model?: string, waitCapMs?: number): LlmError {
  const all = pool.getAccounts(), accounts = all.filter((a) => a.enabled), disabled = all.length - accounts.length
  const now = Date.now()
  const reasons = accounts.map((a) =>
    typeof pool.explainIneligibility === 'function' ? pool.explainIneligibility(a, family, now, model) : (pool.isAccountEligible(a, family) ? null : 'cooldown'))
  let cooling = 0, quotaBlocked = 0, unsupported = 0, modelUnsupported = 0
  for (const r of reasons) {
    if (r === 'cooldown') cooling++
    else if (r === 'quota') quotaBlocked++
    else if (r === 'unsupported') unsupported++
    else if (r === 'model-unsupported') modelUnsupported++
  }
  const signedOut = accounts.filter((a) => a.authRequired === true).length
  const countdown = pool.getEarliestAvailableCountdown?.(family) ?? pool.getEarliestResetCountdown(family)
  let why: string
  if (accounts.length === 0 && all.length > 0) why = 'all accounts are disabled (enable an account in the console or run /agy enable-account)'
  else if (signedOut > 0 && signedOut === accounts.length) why = 'every account needs a re-login (run /agy auth)'
  else {
    const d: string[] = []
    if (cooling) d.push(`${cooling} in cooldown`)
    if (quotaBlocked) d.push(`${quotaBlocked} quota-exhausted`)
    if (unsupported) d.push(`${unsupported} lack ${family} access`)
    if (modelUnsupported) d.push(`${modelUnsupported} lack model "${model ?? ''}" in their catalog`)
    if (signedOut) d.push(`${signedOut} signed out`)
    if (disabled) d.push(`${disabled} disabled`)
    why = `no account can serve ${family} right now${d.length ? ` (${d.join(', ')})` : ''}`
  }
  const waitStr = countdown !== null && countdown > 0 ? ` (earliest reset in ${Math.ceil(countdown / 1000)}s)` : ''
  const capHint = waitCapMs !== undefined && waitCapMs > 0 && countdown !== null && countdown > waitCapMs
    ? ` The reset is beyond the ${Math.ceil(waitCapMs / 1000)}s wait cap (poolResetWaitMs); raise the cap to outlast it.` : ''
  const hint = modelUnsupported > 0 && !unsupported && !quotaBlocked && !cooling
    ? `Requested model "${model ?? ''}" is not in any enabled account's catalog — refresh the model list (POST /plugins/agy-link/pool/refresh-quota) or pick a listed model. It is NOT a missing ${family} plan.`
    : unsupported > 0 && !quotaBlocked && !cooling
      ? `No enabled account has access to ${family} (requires a plan with ${family} enabled).`
      : quotaBlocked > 0 && !cooling
        ? 'Add an account, wait for the quota reset, or run /agy clear-cooldown to override the current quota snapshot.'
        : 'Add an account, wait for reset, or run /agy clear-cooldown.'
  return new LlmError(`All Antigravity accounts are unavailable: ${why}${waitStr}. ${hint}${capHint}`, Err.AGY_ERROR)
}

export async function selectSessionAccount(input: AccountSelectionInput): Promise<AccountSelectionResult> {
  const { deps, cfg, model, isAux, sessionKey, reasoningEffort, signal } = input
  let activeModel = model === '' ? cfg.defaultModel : model
  let family = modelFamilyOf(activeModel)
  if (model === '' && activeModel !== '' && !isAux && sessionKey !== '') deps.syncSessionModel?.(sessionKey, activeModel, reasoningEffort)
  const pool = deps.pool
  let account: ManagedAccount | undefined
  const avoid = new Set(input.avoidAccountIds ?? [])
  const quotaModel = (input.quotaModel ?? '').trim()
  const pick = (): ManagedAccount | undefined => {
    if (!pool) return undefined
    const picked = quotaModel !== '' && typeof pool.findAccount === 'function'
      ? pool.findAccount(family, activeModel, quotaModel, input.avoidAccountIds) ?? undefined
      : pool.selectAccount(family, activeModel) ?? undefined
    return picked && !avoid.has(picked.id) && (quotaModel === '' || isModelQuotaClear(picked, family, quotaModel, Date.now())) ? picked : undefined
  }
  if (pool && !isAux && sessionKey !== '') pruneDeletedSessionBindings(deps, sessionKey)
  if (pool) account = pick()
  if (account && pool && quotaModel === '') {
    if (typeof pool.markAccountActive === 'function') pool.markAccountActive(account.id, family)
    else pool.setActiveAccount(account.id, family)
  }
  if (!account && pool && pool.getAccounts().length > 0) {
    if (input.allowAuxModelFallback) {
      const auxFb = pickAuxFallbackCandidate(pool, family, activeModel)
      if (auxFb) { account = auxFb.account; family = auxFb.family; activeModel = auxFb.activeModel }
    }
    if (!account && cfg.autoFallbackModel) {
      const fb = crossFamilyFallback(pool, family)
      if (fb) {
        account = fb.account; family = fb.family
        if (fb.activeModel) activeModel = fb.activeModel
        if (!isAux && sessionKey) deps.syncSessionModel?.(sessionKey, activeModel)
      }
    }
    if (!account && !isAux) account = await waitForPoolReset(deps, pool, family, activeModel, pick, cfg.poolResetWaitMs, signal)
    if (!account) account = await healStaleModelSnapshot(deps, pool, family, activeModel)
    if (!account) throw unavailableError(pool, family, activeModel, cfg.poolResetWaitMs)
  }
  return { account, family, activeModel }
}
