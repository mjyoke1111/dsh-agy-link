export type ChecklistStepStatus = 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed'
export interface ChecklistStepItem { title: string; status: ChecklistStepStatus }
export interface ChecklistSummary { done: number; total: number; inProgress: number; pending: number; skipped: number; failed: number; activeTitle: string }
export interface DshTodoItem { content: string; status: 'pending' | 'in_progress' | 'completed' }

export function normalizeChecklistStatus(raw: unknown): ChecklistStepStatus {
  if (typeof raw !== 'string') return 'pending'
  const s = raw.trim().toLowerCase()
  if (s === 'done' || s === 'completed' || s === 'complete' || s === 'x') return 'done'
  if (s === 'in_progress' || s === 'in-progress' || s === 'in progress' || s === 'active' || s === 'running' || s === '>' || s === '/') return 'in_progress'
  if (s === 'skipped' || s === 'skip' || s === 'canceled' || s === 'cancelled' || s === '-') return 'skipped'
  if (s === 'failed' || s === 'fail' || s === 'error' || s === '!') return 'failed'
  return 'pending'
}

const CHECKLIST_LINE_RE = /^\s*-\s*\[( |x|X|>|\/|-|!)\]\s+(.+?)\s*$/

export function parseChecklistMarkdown(md: string): ChecklistStepItem[] {
  if (typeof md !== 'string' || !md.trim()) return []
  const items: ChecklistStepItem[] = []
  for (const line of md.split(/\r?\n/)) {
    const m = CHECKLIST_LINE_RE.exec(line)
    const title = m?.[2]?.trim()
    if (m && title) items.push({ title, status: normalizeChecklistStatus(m[1]) })
  }
  return items
}

function parseStepEntry(entry: unknown): ChecklistStepItem | null {
  if (typeof entry === 'string') {
    const parsed = parseChecklistMarkdown(entry)
    if (parsed.length > 0) return parsed[0]!
    const t = entry.trim()
    return t ? { title: t, status: 'pending' } : null
  }
  if (typeof entry !== 'object' || entry === null) return null
  const rec = entry as Record<string, unknown>
  const rawTitle = rec.title ?? rec.Title ?? rec.content ?? rec.Content ?? rec.text ?? rec.name
  const title = typeof rawTitle === 'string' ? rawTitle.trim() : ''
  return title ? { title, status: normalizeChecklistStatus(rec.status ?? rec.Status ?? rec.state) } : null
}

export function parseChecklistSteps(input: unknown, fallbackText?: string): ChecklistStepItem[] {
  if (Array.isArray(input)) {
    const items = input.map(parseStepEntry).filter((x): x is ChecklistStepItem => x !== null)
    if (items.length > 0) return items
  }
  if (typeof input === 'object' && input !== null) {
    const rec = input as Record<string, unknown>
    for (const key of ['steps', 'Steps', 'todos', 'items'] as const) {
      if (Array.isArray(rec[key])) {
        const items = (rec[key] as unknown[]).map(parseStepEntry).filter((x): x is ChecklistStepItem => x !== null)
        if (items.length > 0) return items
      }
    }
    for (const key of ['markdown', 'Markdown', 'output', 'Output'] as const) {
      if (typeof rec[key] === 'string') {
        const items = parseChecklistMarkdown(rec[key] as string)
        if (items.length > 0) return items
      }
    }
  }
  return typeof fallbackText === 'string' ? parseChecklistMarkdown(fallbackText) : []
}

const BOX: Record<ChecklistStepStatus, string> = { done: '[x]', in_progress: '[>]', skipped: '[-]', failed: '[!]', pending: '[ ]' }
export const formatChecklistMarkdown = (steps: readonly ChecklistStepItem[]): string => steps.map((s) => `- ${BOX[s.status] ?? '[ ]'} ${s.title}`).join('\n')

export function summarizeChecklist(steps: readonly ChecklistStepItem[]): ChecklistSummary {
  let done = 0, inProgress = 0, pending = 0, skipped = 0, failed = 0, activeTitle = ''
  for (const s of steps) {
    if (s.status === 'done') done++
    else if (s.status === 'in_progress') { inProgress++; if (!activeTitle) activeTitle = s.title }
    else if (s.status === 'skipped') skipped++
    else if (s.status === 'failed') failed++
    else pending++
  }
  return { done, total: steps.length, inProgress, pending, skipped, failed, activeTitle }
}

export function checklistToDshTodos(steps: readonly ChecklistStepItem[]): DshTodoItem[] {
  const seen = new Set<string>(), out: DshTodoItem[] = []
  for (const s of steps) {
    let base = s.title.trim()
    if (!base) continue
    let status: DshTodoItem['status'] = 'pending'
    if (s.status === 'done') status = 'completed'
    else if (s.status === 'skipped') { status = 'completed'; if (!/\(skipped\)$/i.test(base)) base = `${base} (skipped)` }
    else if (s.status === 'in_progress') status = 'in_progress'
    else if (s.status === 'failed' && !base.startsWith('[!] ')) base = `[!] ${base}`
    let content = base, n = 2
    while (seen.has(content)) content = `${base} (#${n++})`
    seen.add(content)
    out.push({ content, status })
  }
  return out
}
