// Account-scoped model eligibility check with refusal healing on fresh quota snapshots.
import { accountHasArgon, accountSupportsModel, baseModelSlug, effectiveFamilyQuota, modelFamilyOf, modelMatches, type ManagedAccount } from '../common/pool-types.ts'

export interface CatalogView { models?: readonly { id: string }[]; source?: string }
export interface ModelSupportContext {
  unsupportedModels: ReadonlyMap<string, ReadonlyMap<string, number> | ReadonlySet<string>>
  catalogFor: (accountId: string) => CatalogView | undefined
  pool: unknown
}

export const LISTED_REFUSAL_RETRY_MS = 2 * 60_000

function refusalHealed(acc: ManagedAccount, model: string, learnedAt: number): boolean {
  const quota = effectiveFamilyQuota(acc, modelFamilyOf(model))
  const models = quota?.models ?? []
  const lower = model.trim().toLowerCase()
  const listed = models.some((m) => modelMatches(model, m.modelId))
    || (lower === 'gemini-pro-orchestrator-neon' && models.some((m) => modelMatches('gemini-4-neon', m.modelId)))
    || ((lower === 'gemini-pro-orchestrator' || lower === 'gemini-pro-orchestrator-carbon') && models.some((m) => modelMatches('gemini-4-carbon', m.modelId)))
    || ((lower === 'gemini-pro-orchestrator-g1-pro' || lower === 'gemini-pro-orchestrator-argon') && accountHasArgon(acc))
  return listed && ((quota?.updatedAt ?? 0) > learnedAt || Date.now() - learnedAt >= LISTED_REFUSAL_RETRY_MS)
}

export function accountCanServeModel(acc: ManagedAccount, model: string, ctx: ModelSupportContext): boolean {
  const entry = ctx.unsupportedModels.get(acc.id)
  if (entry) {
    const slug = baseModelSlug(model)
    if (entry instanceof Map) {
      const learnedAt = entry.get(slug)
      if (learnedAt !== undefined && !refusalHealed(acc, model, learnedAt)) return false
    } else if (entry.has(slug)) return false
  }
  return accountSupportsModel(acc, model, ctx.pool as never, ctx.catalogFor(acc.id))
}
