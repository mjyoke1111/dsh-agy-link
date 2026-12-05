import type { PluginConfig } from '../../common/types.ts'
import { defaultEffortFor, findEntry, resolveModelSlug, type Catalog } from '../../host/models.ts'
import { PREFERRED_GEMINI_HYDROGEN } from '../../common/model-lineup.ts'
import type { TranslateTarget } from './types.ts'

function compareNatural(a: string, b: string): number {
  const na = a.split(/(\d+)/), nb = b.split(/(\d+)/)
  for (let i = 0; i < Math.max(na.length, nb.length); i++) {
    const x = na[i] ?? '', y = nb[i] ?? '', xn = Number(x), yn = Number(y)
    if (Number.isFinite(xn) && Number.isFinite(yn) && x !== '' && y !== '') { if (xn !== yn) return xn - yn }
    else if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

export function resolveTranslateTarget(cfg: PluginConfig, catalog: Catalog, override?: { model?: string; effort?: string }): TranslateTarget {
  const requested = (override?.model ?? cfg.translateModel ?? '').trim()
  let model = '', entry = requested ? findEntry(catalog, requested) : undefined
  if (requested && entry) model = entry.id
  else if (requested && override?.model !== undefined) { model = resolveModelSlug(requested); entry = findEntry(catalog, model) }
  else {
    for (const cand of [PREFERRED_GEMINI_HYDROGEN, ...(cfg.defaultModel ? [cfg.defaultModel] : [])]) {
      const found = findEntry(catalog, cand)
      if (found) { model = found.id; entry = found; break }
    }
    if (!model) {
      const pick = catalog.models.filter((m) => /gemini/i.test(m.id) && /flash/i.test(m.id)).sort((a, b) => compareNatural(b.id, a.id))[0] ?? catalog.models[0]
      if (pick) { model = pick.id; entry = pick }
    }
  }
  const wanted = (override?.effort ?? cfg.translateEffort ?? '').trim()
  const effort = entry?.efforts?.length
    ? (wanted && entry.efforts.includes(wanted) ? wanted : defaultEffortFor({ ...entry, efforts: entry.efforts }, cfg) ?? '')
    : ''
  return { model, effort }
}
