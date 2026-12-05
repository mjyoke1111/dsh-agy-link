export const REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number]
export const EFFORT_LABELS: Readonly<Record<string, string>> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra', max: 'Max' }
export const effortLabel = (id: string): string => { const k = typeof id === 'string' ? id.trim().toLowerCase() : ''; return EFFORT_LABELS[k] ?? (typeof id === 'string' ? id.trim() : '') }
export const isEffortId = (value: string): boolean => (REASONING_EFFORTS as readonly string[]).includes(typeof value === 'string' ? value.trim().toLowerCase() : '')
export const EFFORT_SUFFIXES: readonly string[] = [...REASONING_EFFORTS].sort((a, b) => b.length - a.length || a.localeCompare(b))
export const EFFORT_SUFFIX_RE = new RegExp(`-(?:tiered-)?(?:${EFFORT_SUFFIXES.join('|')}|tiered|thinking)$`, 'i')
export const EFFORT_LABEL_SUFFIX_RE = new RegExp(`\\s*\\((?:${[...new Set([...REASONING_EFFORTS, ...Object.values(EFFORT_LABELS)])].join('|')})\\)\\s*$`, 'i')

export function splitEffortSuffix(slug: string): { base: string; effort?: string } {
  const id = typeof slug === 'string' ? slug.trim() : ''
  for (const effort of EFFORT_SUFFIXES) {
    const suffix = '-' + effort
    if (id.length > suffix.length && id.endsWith(suffix)) return { base: id.slice(0, -suffix.length), effort }
  }
  return { base: id }
}

export function normalizeEfforts(list: Iterable<string> | undefined | null): string[] {
  if (!list) return []
  const present = new Set<string>(), order: string[] = []
  for (const raw of list) {
    if (typeof raw !== 'string') continue
    const id = raw.trim().toLowerCase()
    if (id && !present.has(id)) { present.add(id); order.push(id) }
  }
  return [...REASONING_EFFORTS.filter((e) => present.has(e)), ...order.filter((e) => !(REASONING_EFFORTS as readonly string[]).includes(e))]
}
