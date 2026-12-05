import type { ModelFamily, ManagedAccount } from '../../common/pool-types.ts'
import { accountHasArgon, effectiveFamilyQuota, modelFamilyOf } from '../../common/pool-types.ts'
import { foldEfforts, type CatalogEntry, type RawModel } from './parse.ts'

const QUOTA_FAMILIES: readonly ModelFamily[] = ['google', 'argon', 'anthropic', 'openai']
const isQuotaCatalogNoise = (slug: string): boolean => /-sonar$|-image(?:$|-)|-tiered(?:$|-)/i.test(slug)

export function quotaModelsForAccount(account: ManagedAccount | undefined | null): RawModel[] {
  const quotas = account?.quotas
  if (!quotas) return []
  const out: RawModel[] = [], seen = new Set<string>()
  for (const family of QUOTA_FAMILIES) {
    const rows = quotas[family]?.models
    if (!Array.isArray(rows)) continue
    for (const row of rows) {
      if (!row || typeof row.modelId !== 'string') continue
      const slug = row.modelId.trim()
      if (!slug || seen.has(slug) || isQuotaCatalogNoise(slug)) continue
      seen.add(slug)
      out.push({ slug, label: typeof row.displayName === 'string' && row.displayName.trim() ? row.displayName.trim() : slug })
    }
  }
  return out
}

export const quotaCatalogForAccount = (account: ManagedAccount | undefined | null): CatalogEntry[] => foldEfforts(quotaModelsForAccount(account))

export function mergeCatalogWithQuotaModels(discovered: readonly CatalogEntry[], quota: readonly CatalogEntry[]): CatalogEntry[] {
  if (!quota.length) return [...discovered]
  const merged: CatalogEntry[] = [], byId = new Map<string, CatalogEntry>(), index = new Map<string, number>()
  const add = (entry: CatalogEntry, allowOverrideName: boolean): void => {
    const existingAt = index.get(entry.id)
    if (existingAt === undefined) { index.set(entry.id, merged.length); byId.set(entry.id, entry); merged.push(entry); return }
    const existing = byId.get(entry.id)
    if (!existing) return
    const next: CatalogEntry = {
      id: existing.id,
      name: allowOverrideName && existing.name === existing.id && entry.name !== entry.id ? entry.name : existing.name,
      efforts: unionEfforts(existing.efforts, entry.efforts),
    }
    byId.set(entry.id, next); merged[existingAt] = next
  }
  for (const entry of discovered) add(entry, false)
  for (const entry of quota) add(entry, true)
  return disambiguateLabels(merged)
}

function disambiguateLabels(entries: readonly CatalogEntry[]): CatalogEntry[] {
  const groups = new Map<string, CatalogEntry[]>()
  for (const entry of entries) { const b = groups.get(entry.name); if (b) b.push(entry); else groups.set(entry.name, [entry]) }
  const keep = new Set<string>()
  for (const rows of groups.values()) {
    if (rows.length === 1) continue
    const stem = rows.find((c) => c.name !== c.id && rows.every((o) => o === c || o.id.startsWith(c.id + '-')))
    if (stem) keep.add(stem.id)
  }
  return entries.map((e) => (e.name === e.id || (groups.get(e.name)?.length ?? 0) <= 1 || keep.has(e.id) ? e : { ...e, name: e.id }))
}

function unionEfforts(a: readonly string[] | null, b: readonly string[] | null): readonly string[] | null {
  const left = a ?? [], right = b ?? []
  if (!right.length) return a
  if (!left.length) return b
  const extra = right.filter((e) => !left.includes(e))
  return extra.length ? [...left, ...extra] : a
}

function accountQuotaOffers(account: ManagedAccount, wanted: string): boolean {
  const rows = effectiveFamilyQuota(account, modelFamilyOf(wanted))?.models
  const matches = (target: string): boolean => Array.isArray(rows) && rows.some((r) => {
    if (!r || typeof r.modelId !== 'string') return false
    const c = r.modelId.trim().toLowerCase()
    return c === target || c.startsWith(target + '-')
  })
  if (matches(wanted)) return true
  if (wanted === 'gemini-pro-orchestrator-neon') return matches('gemini-4-neon')
  if (wanted === 'gemini-pro-orchestrator' || wanted === 'gemini-pro-orchestrator-carbon') return matches('gemini-4-carbon')
  if (wanted === 'gemini-pro-orchestrator-g1-pro' || wanted === 'gemini-pro-orchestrator-argon') return accountHasArgon(account)
  return false
}

export function accountsOfferingModel(accounts: readonly ManagedAccount[], modelId: string): string[] {
  const wanted = modelId.trim().toLowerCase()
  return wanted ? accounts.filter((a): a is ManagedAccount => Boolean(a) && a.enabled !== false && accountQuotaOffers(a, wanted)).map((a) => a.id) : []
}
