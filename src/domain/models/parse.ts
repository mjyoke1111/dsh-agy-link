import type { FallbackModelDef, PluginConfig } from '../../common/types.ts'
import { EFFORT_LABEL_SUFFIX_RE, EFFORT_SUFFIXES, normalizeEfforts, splitEffortSuffix } from '../../common/reasoning.ts'
import { PREFERRED_CLAUDE, PREFERRED_CLAUDE_OPUS, PREFERRED_GEMINI_HYDROGEN, PREFERRED_OPENAI } from '../../common/model-lineup.ts'

export interface RawModel { slug: string; label: string }
export interface CatalogEntry { id: string; name: string; efforts: readonly string[] | null }
export interface Catalog { source: 'discovered' | 'fallback'; models: readonly CatalogEntry[]; discoveredAt: number; lastError?: string }

export const isUnauthenticatedModelsFallback = (stdout: string, stderr: string): boolean =>
  /please sign in|not signed in|not logged in|authentication required|silent auth failed|auth mode is unspecified/i.test(stderr + '\n' + stdout)

export function sameCatalogEntry(a: CatalogEntry, b: CatalogEntry | undefined): boolean {
  if (!b || a.id !== b.id || a.name !== b.name) return false
  const ea = a.efforts ?? null, eb = b.efforts ?? null
  return ea === eb || (Boolean(ea && eb && ea.length === eb.length) && ea!.every((v, i) => v === eb![i]))
}

export function parseModelsOutput(stdout: string): RawModel[] {
  const text = stdout.trim()
  if (!text) return []
  try { const list = extractModelList(JSON.parse(text)); if (list) return dedupeBySlug(list) } catch {}
  const out: RawModel[] = []
  for (const line of text.split(/\n/)) {
    const t = line.trim()
    if (!t || /^(fetching|error|failed|warning|please sign in|tip:)/i.test(t)) continue
    const m = t.match(/^(\S+)(?:\t+|\s{2,})(.+)$/)
    if (m?.[1] && m[2]) out.push({ slug: m[1], label: m[2].trim() })
    else if (/^\S+$/.test(t)) out.push({ slug: t, label: t })
  }
  return dedupeBySlug(out)
}

function dedupeBySlug(raw: readonly RawModel[]): RawModel[] {
  const seen = new Set<string>(), out: RawModel[] = []
  for (const r of raw) {
    if (!r.slug || typeof r.slug !== 'string') continue
    const slug = r.slug.trim()
    if (!slug || seen.has(slug)) continue
    seen.add(slug)
    out.push({ slug, label: typeof r.label === 'string' && r.label.trim() ? r.label.trim() : slug })
  }
  return out
}

function extractModelList(parsed: unknown): RawModel[] | null {
  let arr: unknown[] | null = Array.isArray(parsed) ? parsed : null
  if (!arr && parsed && typeof parsed === 'object') {
    const o = parsed as Record<string, unknown>
    for (const k of ['models', 'items', 'data', 'result']) if (Array.isArray(o[k])) { arr = o[k] as unknown[]; break }
  }
  if (!arr) return null
  const out: RawModel[] = []
  for (const item of arr) {
    if (typeof item === 'string') { out.push({ slug: item, label: item }); continue }
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    const slugV = o.slug ?? o.id ?? o.name ?? o.model
    const labelV = o.label ?? o.display_name ?? o.displayName ?? o.title ?? slugV
    if (typeof slugV === 'string' && slugV) out.push({ slug: slugV, label: typeof labelV === 'string' ? labelV : slugV })
  }
  return out
}

export function foldEfforts(raw: readonly RawModel[]): CatalogEntry[] {
  const bases = new Map<string, { label: string; efforts: Set<string> }>(), verbatim: CatalogEntry[] = [], slugSet = new Set(raw.map((r) => r.slug))
  for (const r of raw) {
    if (!r.slug.startsWith('gemini') && !r.slug.startsWith('argon') && !r.slug.startsWith('claude')) { verbatim.push({ id: r.slug, name: r.label, efforts: null }); continue }
    const split = splitEffortSuffix(r.slug)
    if (split.effort !== undefined && (slugSet.has(split.base) || raw.some((x) => x.slug !== r.slug && splitEffortSuffix(x.slug).base === split.base))) {
      const entry = bases.get(split.base) ?? { label: stripEffortLabel(r.label, split.effort), efforts: new Set<string>() }
      entry.efforts.add(split.effort); bases.set(split.base, entry); continue
    }
    verbatim.push({ id: r.slug, name: r.label, efforts: null })
  }
  const folded: CatalogEntry[] = []
  for (const [id, v] of bases) { const efforts = normalizeEfforts(v.efforts); folded.push({ id, name: v.label || id, efforts: efforts.length ? efforts : null }) }
  const rawOrder = new Map(raw.map((r, i) => [r.slug, i] as const))
  const rank = (e: CatalogEntry): number => {
    let best = Infinity
    for (const r of raw) if (r.slug === e.id || r.slug.startsWith(e.id + '-')) best = Math.min(best, rawOrder.get(r.slug) ?? Infinity)
    return best
  }
  return [...folded, ...verbatim.filter((e) => !bases.has(e.id))].sort((a, b) => rank(a) - rank(b))
}

function stripEffortLabel(label: string, eff: string): string {
  const byLabel = label.replace(EFFORT_LABEL_SUFFIX_RE, '').trim()
  return byLabel !== label.trim() ? byLabel : label.replace(new RegExp('\\s*\\(?' + eff + '\\)?\\s*$', 'i'), '').trim()
}

export const buildFallbackCatalog = (defs: readonly FallbackModelDef[]): CatalogEntry[] =>
  defs.filter((d) => Boolean(d && typeof d.id === 'string' && d.id.trim())).map((d) => ({
    id: d.id.trim(), name: typeof d.name === 'string' && d.name.trim() ? d.name.trim() : d.id.trim(),
    efforts: Array.isArray(d.efforts) && d.efforts.length ? d.efforts.filter((e) => typeof e === 'string' && e.trim()) : null,
  }))

export function sanitizeCatalogEntries(models: readonly CatalogEntry[]): { entries: Array<{ id: string; name: string; efforts: string[] }>; dropped: string[] } {
  const seen = new Set<string>(), entries: Array<{ id: string; name: string; efforts: string[] }> = [], dropped: string[] = []
  for (const m of models) {
    if (!m || typeof m.id !== 'string') continue
    const id = m.id.trim()
    if (!id) continue
    if (seen.has(id)) { dropped.push(id); continue }
    seen.add(id)
    entries.push({ id, name: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : id, efforts: normalizeEfforts(m.efforts) })
  }
  return { entries, dropped }
}

const CLAUDE55_SLUG_EFFORT_RE = new RegExp(`^(claude-(?:sonnet|opus)-5-5)-(?:${EFFORT_SUFFIXES.join('|')})$`)

export function resolveModelSlug(id: string): string {
  const s = id.trim().toLowerCase()
  if (s === 'claude-opus') return PREFERRED_CLAUDE_OPUS
  if (s === 'claude-sonnet') return PREFERRED_CLAUDE
  if (s === 'claude-opus-4-6' || s === 'claude-opus-4-8' || s === 'claude-opus-4.6' || s === 'claude-opus-4-5') return 'claude-opus-4-6-thinking'
  if (s === 'claude-sonnet-4.6' || s === 'claude-sonnet-4-5') return 'claude-sonnet-4-6'
  if (s === 'gpt-oss-120b' || s === 'gpt-oss-20b' || s === 'gpt-oss') return PREFERRED_OPENAI
  if (s === 'gemini-3.8-flash' || s === 'gemini-3.8-flash-tiered') return PREFERRED_GEMINI_HYDROGEN
  const claude55 = s.match(CLAUDE55_SLUG_EFFORT_RE)
  return claude55?.[1] ?? id.trim()
}

export function findEntry(catalog: Catalog, id: string): CatalogEntry | undefined {
  const direct = catalog.models.find((m) => m.id === id)
  if (direct) return direct
  const resolved = resolveModelSlug(id)
  return resolved !== id ? catalog.models.find((m) => m.id === resolved) : undefined
}

export function defaultEffortFor(entry: CatalogEntry, cfg: PluginConfig): string | undefined {
  if (!entry.efforts?.length) return undefined
  if (cfg.defaultEffort && entry.efforts.includes(cfg.defaultEffort)) return cfg.defaultEffort
  for (const pref of ['high', 'medium', 'low']) if (entry.efforts.includes(pref)) return pref
  return entry.efforts[entry.efforts.length - 1]
}
