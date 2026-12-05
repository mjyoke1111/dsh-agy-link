import { argonSharesGoogleGroup, modelFamilyOf, modelMatches, type FamilyQuotaInfo, type ManagedAccount, type ModelFamily } from '../../common/pool-types.ts'
import type { WarmupWindowMode } from '../../common/types.ts'
import { isFamilyCooling } from '../../common/quota-bench.ts'
import { PREFERRED_CLAUDE, PREFERRED_GEMINI_HYDROGEN, PREFERRED_OPENAI } from '../../common/model-lineup.ts'
import { EFFORT_SUFFIXES } from '../../common/reasoning.ts'
import { quotaDescriptionOmitsFamily } from '../../domain/quota/buckets.ts'

const CLAUDE55_EFFORT_RE = new RegExp(`^(claude-(?:sonnet|opus)-5-5)-(?:${EFFORT_SUFFIXES.join('|')})$`)
const EFFORT_TAIL_RE = /-(?:low|medium|high|xhigh|max)$/i

export const SIX_DAYS_MS = 6 * 24 * 3600 * 1000
export const FOUR_HOURS_MS = 4 * 3600 * 1000
export const THIRTY_DAYS_MS = 30 * 24 * 3600 * 1000
export const FAILURE_BACKOFF_MS = 30 * 60 * 1000
export const MODEL_UNAVAILABLE_PARK_MS = 24 * 3600 * 1000
export const SLIDING_IDLE_RETRY_MS = 2 * 3600 * 1000

export function toCliWarmupModel(model: string): string {
  const clean = model.trim().toLowerCase()
  if (clean === 'gemini-3-flash' || clean === 'gemini-3.8-flash' || clean === 'gemini-3.8-flash-tiered') return PREFERRED_GEMINI_HYDROGEN
  const tiered = clean.match(/^(gemini-3\.\d+-flash)-tiered$/)
  if (tiered?.[1]) return tiered[1]
  if (clean === 'argon' || clean.startsWith('gemini-4-argon-')) return 'gemini-4-argon'
  return clean.match(CLAUDE55_EFFORT_RE)?.[1] ?? model.trim()
}

const isWarmupNoiseModel = (id: string): boolean => /-sonar$|-image(?:$|-)|-tiered(?:$|-)/i.test(id.trim())

export function openaiSharesAnthropicGroup(account: ManagedAccount): boolean {
  const anthropic = account.quotas?.anthropic, openai = account.quotas?.openai
  if (!anthropic || !openai) return false
  const desc = (openai.description ?? '').trim().toLowerCase()
  if (desc.includes('claude')) return true
  return desc !== '' && desc === (anthropic.description ?? '').trim().toLowerCase()
}

export function isWarmupFamilyActive(account: ManagedAccount, family: ModelFamily, catalogModels?: readonly { id: string }[]): boolean {
  const quotas = account.quotas ?? {}, q = quotas[family]
  if (!q) return false
  if (family === 'argon' && argonSharesGoogleGroup(account) && quotas.google !== undefined) return false
  if (quotaDescriptionOmitsFamily(family, q.description)) return false
  const hasCatalog = Array.isArray(catalogModels) && catalogModels.length > 0
  if (hasCatalog && !catalogModels.some((m) => modelFamilyOf(m.id) === family)) return false
  if (family === 'openai' && openaiSharesAnthropicGroup(account) && quotas.anthropic !== undefined && (!hasCatalog || catalogModels.some((m) => modelFamilyOf(m.id) === 'anthropic'))) return false
  return true
}

export function pickWarmupModelForFamily(family: ModelFamily, monitoredModels: readonly string[] = [], account?: ManagedAccount, catalogModels?: readonly { id: string }[]): string {
  const cat = catalogModels?.length ? catalogModels.map((m) => m.id).filter((id) => modelFamilyOf(id) === family && !isWarmupNoiseModel(id)) : []
  const pickMon = (pool: readonly string[]) => monitoredModels.find((m) => pool.some((c) => modelMatches(m, c)))
  if (family === 'argon') {
    if (cat.length) return toCliWarmupModel(pickMon(cat) ?? cat.find((id) => id.toLowerCase().includes('gemini-4-argon')) ?? cat[0]!)
    const m = account?.quotas?.argon?.models?.find((x) => x.modelId.includes('argon') && !isWarmupNoiseModel(x.modelId))
    return m ? toCliWarmupModel(m.modelId) : 'gemini-4-argon'
  }
  if (family === 'anthropic') {
    const models = cat.length ? cat : (account?.quotas?.anthropic?.models?.map((m) => m.modelId).filter((id) => !isWarmupNoiseModel(id)) ?? [])
    if (models.length) {
      const chosen = pickMon(models) ?? models.find((m) => m.includes('sonnet')) ?? models.find((m) => m.toLowerCase().includes('claude'))
      if (chosen) return toCliWarmupModel(chosen)
    }
    return toCliWarmupModel(monitoredModels.find((m) => m.toLowerCase().includes('claude')) ?? PREFERRED_CLAUDE)
  }
  if (family === 'openai') {
    if (cat.length) return toCliWarmupModel(pickMon(cat) ?? cat[0]!)
    const models = account?.quotas?.openai?.models?.map((m) => m.modelId).filter((id) => !isWarmupNoiseModel(id)) ?? []
    return toCliWarmupModel(monitoredModels.find((m) => m.toLowerCase().includes('gpt')) ?? models[0] ?? PREFERRED_OPENAI)
  }
  if (cat.length) {
    const pref = monitoredModels.find((m) => { const n = toCliWarmupModel(m); return !n.toLowerCase().includes('argon') && cat.some((c) => modelMatches(n, c)) })
    if (pref) return toCliWarmupModel(pref)
    const pick = cat.find((id) => id.toLowerCase().includes('hydrogen')) ?? cat.find((id) => !id.toLowerCase().includes('orchestrator')) ?? cat[0]!
    return toCliWarmupModel(pick.replace(EFFORT_TAIL_RE, ''))
  }
  const found = monitoredModels.find((m) => m.toLowerCase().includes('gemini') && !m.toLowerCase().includes('argon'))
  if (found) return toCliWarmupModel(found)
  const gModels = account?.quotas?.google?.models?.map((m) => m.modelId).filter((id) => !isWarmupNoiseModel(id) && !id.toLowerCase().includes('argon')) ?? []
  const pick = gModels.find((id) => id.toLowerCase().includes('hydrogen')) ?? gModels[0]
  return toCliWarmupModel(pick ? pick.replace(EFFORT_TAIL_RE, '') : PREFERRED_GEMINI_HYDROGEN)
}

export interface WarmupResult {
  accountId: string; alias: string; email?: string; model: string; success: boolean
  status?: number; error?: string; durationMs: number; skipped?: boolean; skipReason?: string; terminal?: boolean
}
export interface WarmupTarget {
  family: ModelFamily; model: string; historyKey: string; failureKey: string
  window?: 'weekly' | '5h'; extraHistoryKeys?: string[]; slidingIdle?: boolean
}
export type WarmupPlan = { kind: 'targets'; targets: WarmupTarget[] } | { kind: 'skip'; model: string; reason: string }
export interface WarmupErrorInfo { error: string; terminal: boolean; appealUrl?: string; validationUrl?: string }

export const isModelUnavailableError = (text: string): boolean =>
  /no longer available|is not available|is retired|unknown model|model not found|not recognized|unsupported model/i.test(text)
export const warmupDelayMs = (): number => 1500 + Math.floor(Math.random() * 1500)
export const warmupAccountGapMs = (random: () => number = Math.random): number => 30_000 + Math.floor(random() * 90_000)

export const skippedWarmupResult = (account: ManagedAccount, model: string, reason: string, success = false): WarmupResult => ({
  accountId: account.id, alias: account.alias, email: account.email, model, success, durationMs: 0, skipped: true, skipReason: reason,
})

function windowDue(
  resetIso: string | undefined, windowCooldownMs: number, force: boolean, ignoreFailureBackoff: boolean,
  now: number, historyKey: string, slidingIdle: boolean, isCoolingDown: (k: string, ms: number) => boolean,
): { shouldWarm: boolean; failureKey: string } {
  const hasRecent = !ignoreFailureBackoff && isCoolingDown(historyKey, windowCooldownMs)
  let shouldWarm = false
  if (force) shouldWarm = true
  else if (hasRecent && slidingIdle) shouldWarm = !isCoolingDown(historyKey, SLIDING_IDLE_RETRY_MS)
  else if (!hasRecent) {
    const resetTs = resetIso ? Date.parse(resetIso) : NaN
    shouldWarm = slidingIdle || !resetIso || Number.isNaN(resetTs) || now >= resetTs + 15_000 || resetTs - now >= windowCooldownMs
  }
  const failureKey = `${historyKey}:failed`
  if (shouldWarm && !force && !ignoreFailureBackoff && isCoolingDown(failureKey, FAILURE_BACKOFF_MS)) shouldWarm = false
  return { shouldWarm, failureKey }
}

export function planWarmupTargets(params: {
  account: ManagedAccount; force: boolean; ignoreFailureBackoff?: boolean
  configuredModels: readonly string[] | undefined; catalogModels?: readonly { id: string }[]
  windows?: WarmupWindowMode; slidingIdleKeys?: ReadonlySet<string>; now: number
  isCoolingDown(key: string, cooldownMs: number): boolean
  hasModelSpecificPark?: (identity: string, family: ModelFamily) => boolean
}): WarmupPlan {
  const { account, force, ignoreFailureBackoff = false, configuredModels, catalogModels, windows = 'weekly', slidingIdleKeys, now, isCoolingDown, hasModelSpecificPark } = params
  const identity = account.email || account.id
  if (configuredModels !== undefined && configuredModels.length === 0) return { kind: 'skip', model: 'none', reason: 'No warmup models configured' }
  const monitored = configuredModels ?? [PREFERRED_GEMINI_HYDROGEN, PREFERRED_CLAUDE]
  const quotas = account.quotas ?? {}, targets: WarmupTarget[] = [], byFamModel = new Map<string, WarmupTarget>()
  const checkWeekly = windows === 'weekly' || windows === 'both', check5h = windows === '5h' || windows === 'both'

  for (const fam of Object.keys(quotas) as ModelFamily[]) {
    if (!isWarmupFamilyActive(account, fam, catalogModels)) continue
    const q: FamilyQuotaInfo | undefined = quotas[fam]
    if (!q || (!force && isFamilyCooling(account, fam, now))) continue
    const model = pickWarmupModelForFamily(fam, monitored, account, catalogModels)
    const modelPark = `${identity}:${fam}:parked:${model}`, famPark = `${identity}:${fam}:parked`
    const isParked = hasModelSpecificPark?.(identity, fam)
      ? isCoolingDown(modelPark, MODEL_UNAVAILABLE_PARK_MS)
      : (isCoolingDown(modelPark, MODEL_UNAVAILABLE_PARK_MS) || isCoolingDown(famPark, MODEL_UNAVAILABLE_PARK_MS))
    if (!force && !ignoreFailureBackoff && isParked) continue

    const specs: Array<['weekly' | '5h', number | undefined, string | undefined, number]> = [
      ...(checkWeekly ? [['weekly', q.weeklyFraction, q.weeklyResetTime, SIX_DAYS_MS] as ['weekly', number | undefined, string | undefined, number]] : []),
      ...(check5h ? [['5h', q.remainingFraction, q.resetTime, FOUR_HOURS_MS] as ['5h', number | undefined, string | undefined, number]] : []),
    ]
    for (const [win, frac, resetIso, cdMs] of specs) {
      if (frac === undefined || frac < 0.999) continue
      const historyKey = `${identity}:${fam}:${win}`, slidingIdle = slidingIdleKeys?.has(historyKey) === true
      const { shouldWarm, failureKey } = windowDue(resetIso, cdMs, force, ignoreFailureBackoff, now, historyKey, slidingIdle, isCoolingDown)
      if (!shouldWarm) continue
      const existing = byFamModel.get(`${fam}:${model}`)
      if (existing) {
        existing.extraHistoryKeys = [...(existing.extraHistoryKeys ?? []), historyKey]
        if (slidingIdle) existing.slidingIdle = true
      } else {
        const target: WarmupTarget = { family: fam, model, historyKey, failureKey, window: win, ...(slidingIdle ? { slidingIdle: true } : {}) }
        targets.push(target); byFamModel.set(`${fam}:${model}`, target)
      }
    }
  }
  if (!targets.length && force) {
    const slot = Math.floor(now / SIX_DAYS_MS)
    targets.push({ family: 'google', model: pickWarmupModelForFamily('google', monitored, account, catalogModels), historyKey: `${identity}:google:forced:${slot}`, failureKey: `${identity}:google:forced:${slot}:failed`, window: 'weekly' })
  }
  return targets.length ? { kind: 'targets', targets } : { kind: 'skip', model: 'none', reason: 'All weekly quota windows in cooldown or not yet due for reset' }
}

export function describeWarmupError(status: number, body: string): WarmupErrorInfo {
  const detail = body.trim().slice(0, 2000)
  const appealUrl = /"appeal_url"\s*:\s*"([^"]+)"/.exec(body)?.[1] ?? /(https:\/\/forms\.gle\/[A-Za-z0-9_-]+)/.exec(body)?.[1]
  const validationUrl = /"validation_url"\s*:\s*"([^"]+)"/.exec(body)?.[1] ?? /(https:\/\/accounts\.google\.com\/[^\s"')]+)/.exec(body)?.[1]
  const terminal = /TOS_VIOLATION|violation of Terms of Service|service has been disabled in this account/i.test(body)
  const isValidation = !terminal && /VALIDATION_REQUIRED|verify your account/i.test(body)
  const suffix = appealUrl ? ` Appeal: ${appealUrl}` : isValidation && validationUrl ? ` Verify: ${validationUrl}` : ''
  return {
    error: `${status >= 100 ? `HTTP ${status}: ` : ''}${detail}${suffix}`.trim(),
    terminal,
    ...(appealUrl ? { appealUrl } : {}),
    ...(validationUrl ? { validationUrl } : {}),
  }
}
