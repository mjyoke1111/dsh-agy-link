// agy_ask — one-shot delegation tool consulting an Antigravity model via agy CLI.
import { defineTool } from '@deepseek-ai/dsh-tools'
import { EFFORT_SUFFIXES, REASONING_EFFORTS } from '../common/reasoning.ts'
import { parseEffortUnsupported } from './adapter.ts'
import { defaultEffortFor, findEntry, type Catalog } from './models.ts'
import { runAgyOnce, type OneShotDeps } from './oneshot.ts'

const ALIASES: Readonly<Record<string, string>> = {
  flash: 'gemini', pro: 'gemini', gemini: 'gemini', sonnet: 'claude', opus: 'claude', claude: 'claude', 'gpt-oss': 'gpt-oss', oss: 'gpt-oss',
}
const SPACE_RE = /\s+/g
const DIGITS_SPLIT_RE = /(\d+)/
const READ_PATHS_RE = /[ ,]+/

function splitAskQuery(input: string): { base: string; effort?: string } {
  const q = input.trim().toLowerCase()
  const prefix = ALIASES[q] ?? q.replace(SPACE_RE, '-')
  for (const eff of EFFORT_SUFFIXES) {
    if (q.endsWith(' ' + eff) || q.endsWith('-' + eff)) return { base: prefix.slice(0, -(eff.length + 1)), effort: eff }
  }
  return { base: prefix }
}

export const resolveAskEffort = (input: string): string | undefined => (input.trim() ? splitAskQuery(input.trim()).effort : undefined)

function compareNatural(a: string, b: string): number {
  const na = a.split(DIGITS_SPLIT_RE), nb = b.split(DIGITS_SPLIT_RE)
  for (let i = 0; i < Math.max(na.length, nb.length); i++) {
    const x = na[i] ?? '', y = nb[i] ?? '', xn = Number(x), yn = Number(y)
    if (Number.isFinite(xn) && Number.isFinite(yn) && x !== '' && y !== '') { if (xn !== yn) return xn - yn }
    else if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

export function resolveAskModel(input: string, catalog: Catalog, defaultModel: string): string {
  const q = input.trim().toLowerCase()
  if (!q) return defaultModel
  const ids = catalog.models.map((m) => m.id)
  if (ids.includes(q)) return q
  const { base } = splitAskQuery(q)
  const candidates = ids.filter((id) => id.startsWith(base))
  if (candidates.length === 0) return defaultModel || q
  return candidates.sort(compareNatural)[candidates.length - 1] ?? q
}

export function askModelHelp(catalog: Catalog): string {
  const listed = catalog.models.length > 0 ? catalog.models.map((m) => m.id).join(', ') : 'any agy model id'
  return `Model to ask: ${listed}, a family word (${Object.keys(ALIASES).join(', ')}), or an exact slug (default: the bridge default model).`
}

export const askEffortHelp = (): string => `Reasoning effort for effort-capable models: ${REASONING_EFFORTS.join(', ')}.`

export function defineAgyAskTool(deps: OneShotDeps & { catalog: () => Catalog }) {
  return defineTool({
    name: 'agy_ask',
    description: 'Delegate a one-shot task to a Google Antigravity model via the agy CLI (e.g. ask Gemini for a review while keeping the current model). Returns the final answer text.',
    parameters: {
      prompt: { type: 'string', required: true, description: 'The task or question for the Antigravity model.' },
      model: { type: 'string', description: askModelHelp(deps.catalog()) },
      effort: { type: 'string', description: askEffortHelp() },
      mode: { type: 'string', description: 'agy execution mode: plan (read-only), auto (approve safe ops), accept-edits, or skip. Defaults to the bridge permission mode.' },
      agent: { type: 'string', description: 'Optional custom agent name passed via agy --agent.' },
      sandbox: { type: 'boolean', description: 'Optional OS terminal sandbox override passed via agy --sandbox.' },
      settings: { type: 'string', description: 'Optional inline JSON object or path passed via agy --settings.' },
      timeoutMinutes: { type: 'number', description: 'Optional timeout budget in minutes (default 10).' },
      readPaths: { type: 'string', description: 'Optional space/comma-separated text files to inline into the prompt (workspace-relative or absolute; binaries are skipped with a note).' },
      schema: { type: 'string', description: 'Optional JSON Schema (as a JSON string) enforcing the final answer via agy --json-schema.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    timeoutMs: 15 * 60_000,
    async execute(args, exec) {
      const cfg = deps.cfg(), catalog = deps.catalog()
      const model = resolveAskModel(args.model ?? '', catalog, cfg.defaultModel)
      let parsedSchema: unknown
      if (typeof args.schema === 'string' && args.schema.trim()) {
        try { parsedSchema = JSON.parse(args.schema) } catch (e) { throw new Error('agy_ask: schema is not valid JSON: ' + String(e)) }
      }
      const readPaths = typeof args.readPaths === 'string' && args.readPaths.trim() ? args.readPaths.split(READ_PATHS_RE).filter(Boolean) : []
      const entry = findEntry(catalog, model)
      const wanted = args.effort ?? resolveAskEffort(args.model ?? '') ?? (entry?.efforts ? defaultEffortFor(entry, cfg) : undefined)
      const learned = deps.effortUnsupported?.() ?? []
      const refusedBefore = wanted !== undefined && learned.some((m) => m !== '' && (m === model || m === entry?.id))
      const call = (effort: string | undefined) => runAgyOnce(deps, {
        prompt: args.prompt, model: model || undefined, effort, mode: args.mode,
        agent: typeof args.agent === 'string' && args.agent.trim() ? args.agent.trim() : undefined,
        ...(typeof args.sandbox === 'boolean' ? { sandbox: args.sandbox } : {}),
        ...(typeof args.settings === 'string' && args.settings.trim() ? { agySettings: args.settings.trim() } : {}),
        timeoutMs: args.timeoutMinutes ? args.timeoutMinutes * 60_000 : undefined,
        signal: exec.signal, readPaths, schema: parsedSchema,
      })
      let effort = refusedBefore ? undefined : wanted
      let res = await call(effort)
      if (!res.ok && effort !== undefined) {
        const refused = parseEffortUnsupported(String(res.error ?? ''))
        if (refused !== null) { deps.onEffortUnsupported?.(refused); res = await call(undefined) }
      }
      if (!res.ok) throw new Error('agy_ask failed: ' + (res.error ?? 'unknown error'))
      const footer = res.conversationId ? `\n\n(agy conversation: ${res.conversationId} — continue it with: agy --conversation ${res.conversationId})` : ''
      return `${res.text}${footer}\n(${Math.round(res.durationMs / 100) / 10}s)`
    },
  })
}
