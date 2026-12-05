import { effectiveFamilyQuota, modelFamilyOf, type ManagedAccount, type ModelFamily, type ModelQuotaInfo } from './pool-types.ts'
import { normalizeEfforts, splitEffortSuffix } from './reasoning.ts'

export interface AccountModelCatalogItem { id: string; name: string; efforts?: readonly string[] }
export interface AccountModelDisplayItem {
  id: string; name: string; family: ModelFamily; familyLabel: string
  efforts: readonly string[]; remainingFraction?: number; resetTime?: string
}

const FAMILY_LABELS: Readonly<Record<ModelFamily, string>> = { google: 'Gemini', argon: 'Argon', anthropic: 'Claude', openai: 'OpenAI', unknown: 'Other' }
const QUOTA_FAMILIES: readonly ModelFamily[] = ['google', 'argon', 'anthropic', 'openai']
const familyLabelOf = (family: ModelFamily): string => FAMILY_LABELS[family] ?? 'Other'
const isInternalNoiseSlug = (id: string): boolean => /-sonar$|-image(?:$|-)/i.test(id.trim())
const isEffortFoldableSlug = (id: string): boolean => /^(?:gemini|argon|claude)/i.test(id.trim())
const stripTieredSuffix = (id: string): string => (id.endsWith('-tiered') && id.length > 7 ? id.slice(0, -7) : id)

function canonicalQuotaBaseId(rawId: string): { base: string; effort?: string } {
  const trimmed = rawId.trim().toLowerCase()
  if (!isEffortFoldableSlug(trimmed)) return { base: trimmed }
  const split = splitEffortSuffix(trimmed)
  return split.effort !== undefined ? { base: stripTieredSuffix(split.base), effort: split.effort } : { base: stripTieredSuffix(trimmed) }
}

function cleanFallbackDisplayName(rawName: string | undefined, baseId: string, effort?: string): string {
  const name = typeof rawName === 'string' ? rawName.trim() : ''
  if (name === '' || name.toLowerCase() === baseId.toLowerCase()) return baseId
  let cleaned = name
  if (isEffortFoldableSlug(baseId)) {
    cleaned = cleaned.replace(/\s*\(tiered\)\s*$/i, '').trim()
    if (effort) {
      const effLabel = effort === 'xhigh' ? '(?:xhigh|extra)' : effort
      cleaned = cleaned.replace(new RegExp(`\\s*\\(?${effLabel}\\)?\\s*$`, 'i'), '').replace(/\s*\(tiered\)\s*$/i, '').trim()
    }
  }
  return cleaned || baseId
}

function collectAccountQuotaModels(acc: ManagedAccount): Array<{ family: ModelFamily; model: ModelQuotaInfo }> {
  const out: Array<{ family: ModelFamily; model: ModelQuotaInfo }> = []
  for (const fam of QUOTA_FAMILIES) {
    const models = acc.quotas?.[fam]?.models
    if (!Array.isArray(models)) continue
    for (const model of models) if (model && typeof model.modelId === 'string' && model.modelId.trim() !== '') out.push({ family: fam, model })
  }
  return out
}

function pickQuotaStats(matches: readonly ModelQuotaInfo[]): { remainingFraction?: number; resetTime?: string } {
  let minFrac: number | undefined, bestReset: string | undefined
  for (const m of matches) {
    if (typeof m.remainingFraction === 'number' && Number.isFinite(m.remainingFraction) && (minFrac === undefined || m.remainingFraction < minFrac)) {
      minFrac = m.remainingFraction
      if (m.resetTime) bestReset = m.resetTime
    }
    if (!bestReset && m.resetTime) bestReset = m.resetTime
  }
  return { ...(minFrac === undefined ? {} : { remainingFraction: minFrac }), ...(bestReset ? { resetTime: bestReset } : {}) }
}

function projectFromAuthoritativeCatalog(acc: ManagedAccount, catalogModels: readonly AccountModelCatalogItem[]): AccountModelDisplayItem[] {
  const quotaModels = collectAccountQuotaModels(acc), seenIds = new Set<string>(), rows: AccountModelDisplayItem[] = []
  for (const entry of catalogModels) {
    if (!entry || typeof entry.id !== 'string') continue
    const id = entry.id.trim(), lowerId = id.toLowerCase()
    if (id === '' || seenIds.has(lowerId)) continue
    seenIds.add(lowerId)
    const family = modelFamilyOf(id)
    const matched = quotaModels.filter(({ model }) => { const r = model.modelId.trim().toLowerCase(); return r === lowerId || canonicalQuotaBaseId(r).base === lowerId }).map(({ model }) => model)
    let stats = pickQuotaStats(matched)
    if (stats.remainingFraction === undefined && !stats.resetTime) {
      const bucket = effectiveFamilyQuota(acc, family)
      const frac = typeof bucket?.remainingFraction === 'number' ? bucket.remainingFraction : typeof bucket?.weeklyFraction === 'number' ? bucket.weeklyFraction : undefined
      const reset = bucket?.resetTime || bucket?.weeklyResetTime || undefined
      stats = { ...(frac === undefined ? {} : { remainingFraction: frac }), ...(reset ? { resetTime: reset } : {}) }
    }
    rows.push({ id, name: typeof entry.name === 'string' && entry.name.trim() !== '' ? entry.name.trim() : id, family, familyLabel: familyLabelOf(family), efforts: normalizeEfforts(entry.efforts), ...stats })
  }
  return rows
}

function projectFromQuotaFallback(acc: ManagedAccount): AccountModelDisplayItem[] {
  const items: Array<{ id: string; name: string; family: ModelFamily; efforts: Set<string>; remainingFraction?: number; resetTime?: string }> = []
  const byId = new Map<string, (typeof items)[number]>(), byName = new Map<string, (typeof items)[number]>()
  for (const { family: rawFam, model } of collectAccountQuotaModels(acc)) {
    const rawId = model.modelId.trim()
    if (rawId === '' || isInternalNoiseSlug(rawId)) continue
    const { base, effort } = canonicalQuotaBaseId(rawId)
    const detected = modelFamilyOf(base), family = detected !== 'unknown' ? detected : rawFam
    const cleanName = cleanFallbackDisplayName(model.displayName, base, effort)
    const idKey = `${family}::${base}`, nameKey = `${family}::name::${cleanName.toLowerCase()}`
    let item = byId.get(idKey) ?? byName.get(nameKey)
    if (!item) { item = { id: base, name: cleanName, family, efforts: new Set() }; items.push(item) }
    else if (item.name === item.id && cleanName !== base) item.name = cleanName
    byId.set(idKey, item); byName.set(nameKey, item)
    if (effort) item.efforts.add(effort)
    if (typeof model.remainingFraction === 'number' && Number.isFinite(model.remainingFraction) && (item.remainingFraction === undefined || model.remainingFraction < item.remainingFraction)) {
      item.remainingFraction = model.remainingFraction
      if (model.resetTime) item.resetTime = model.resetTime
    }
    if (!item.resetTime && model.resetTime) item.resetTime = model.resetTime
  }
  return items.map((item) => ({
    id: item.id, name: item.name, family: item.family, familyLabel: familyLabelOf(item.family), efforts: normalizeEfforts(item.efforts),
    ...(item.remainingFraction === undefined ? {} : { remainingFraction: item.remainingFraction }),
    ...(item.resetTime ? { resetTime: item.resetTime } : {}),
  }))
}

export const buildAccountModelRows = (acc: ManagedAccount, catalogModels?: readonly AccountModelCatalogItem[]): AccountModelDisplayItem[] =>
  Array.isArray(catalogModels) && catalogModels.length > 0 ? projectFromAuthoritativeCatalog(acc, catalogModels) : projectFromQuotaFallback(acc)

export function accountHasFamilyAccess(acc: ManagedAccount, family: 'anthropic' | 'openai', catalogModels?: readonly Pick<AccountModelCatalogItem, 'id'>[], now = Date.now()): boolean {
  if (Array.isArray(catalogModels) && catalogModels.length > 0) return catalogModels.some((m) => modelFamilyOf(m.id) === family)
  if (acc.quotas?.[family] !== undefined) return true
  const cd = acc.cooldowns?.[family]
  if (cd && cd.cooldownUntil > now) return true
  return !((acc.quotas !== undefined && Object.keys(acc.quotas).length > 0) || (acc.cooldowns !== undefined && Object.keys(acc.cooldowns).length > 0) || Array.isArray(catalogModels))
}
