import { LlmError } from '@deepseek-ai/dsh-llm'
import { Err, type PluginConfig } from '../common/types.ts'
import { defaultEffortFor, type CatalogEntry } from '../domain/models/parse.ts'

const RE_PREFIX = /^.*\//
const RE_EFFORT_FLAG = /--effort/i
const RE_EFFORT_NAMED = /--effort(?:\s+"?[A-Za-z0-9._-]+"?)?\s+is not supported for model\s+"?([A-Za-z0-9._:/-]+)"?/i
const RE_INVALID_SEL = /invalid model selection/i
const RE_EFFORT_UNSUP = /--effort[^\n:]*(?:is not supported|not supported|unsupported)/i
const RE_MODEL_FLAG = /--model\s+"?([A-Za-z0-9._:/-]+)"?/i
const RE_NOT_RECOG_TEST = /not recognized as a known model/i
const RE_NOT_RECOG_1 = /invalid model selection.*?model\s+["']?([^\s"':]+)["']?\s+is not recognized as a known model/i
const RE_NOT_RECOG_2 = /model\s+["']?([^\s"':]+)["']?\s+is not recognized as a known model/i
const RE_CLAUDE_55 = /^claude-(?:sonnet|opus)-5-5/

export function sameModelId(a: string, b: string): boolean {
  const na = a.trim().toLowerCase().replace(RE_PREFIX, '')
  return na !== '' && na === b.trim().toLowerCase().replace(RE_PREFIX, '')
}

export function parseEffortUnsupported(text: string): string | null {
  if (!text || !RE_EFFORT_FLAG.test(text)) return null
  const named = RE_EFFORT_NAMED.exec(text)
  if (named?.[1]) return named[1]
  if (RE_INVALID_SEL.test(text) && RE_EFFORT_UNSUP.test(text)) {
    const model = RE_MODEL_FLAG.exec(text)
    if (model?.[1]) return model[1]
  }
  return null
}

export function parseModelNotRecognized(text: string): string | null {
  if (!text || !RE_NOT_RECOG_TEST.test(text)) return null
  const m = RE_NOT_RECOG_1.exec(text) ?? RE_NOT_RECOG_2.exec(text)
  return m?.[1] || null
}

export class EffortPolicy {
  private cache: Set<string> | null = null
  private seedKey = ''
  private readonly learned = new Set<string>()

  constructor(
    private readonly seed: () => readonly string[] | undefined,
    private readonly log?: (msg: string) => void,
    private readonly onLearned?: (model: string) => void,
  ) {}

  unsupportedModels(): string[] { return [...this.models()] }

  isUnsupported(model: string): boolean {
    if (!model) return false
    for (const known of this.models()) if (sameModelId(known, model)) return true
    return false
  }

  learn(model: string): void {
    if (!model) return
    const set = this.models()
    if (this.isUnsupported(model)) return
    set.add(model); this.learned.add(model)
    this.log?.(`agy refused --effort for model "${model}" — it is now run without an effort flag (effort support is advisory in the catalog; see issue #67)`)
    try { this.onLearned?.(model) } catch {}
  }

  private models(): Set<string> {
    const raw = this.seed() ?? []
    const seeded = (Array.isArray(raw) ? raw : []).filter((m) => typeof m === 'string' && m.trim() !== '')
    const key = seeded.join('\u0000')
    if (this.cache === null || key !== this.seedKey) {
      this.seedKey = key; this.cache = new Set([...seeded, ...this.learned])
    }
    return this.cache
  }
}

export function resolveAttemptEffort(opts: {
  model: string; cfg: PluginConfig; entry: CatalogEntry | undefined; requestedEffort: unknown
  suppressEffort: boolean; pinLowEffort: boolean; isEffortUnsupported: (model: string) => boolean
}): string | undefined {
  const { model, cfg, entry, requestedEffort, suppressEffort, pinLowEffort, isEffortUnsupported } = opts
  if (suppressEffort) return undefined
  const effectiveId = (model || cfg.defaultModel).toLowerCase()
  const canEval = entry !== undefined || effectiveId.startsWith('gemini') || effectiveId.startsWith('argon') || RE_CLAUDE_55.test(effectiveId)
  if (!canEval || isEffortUnsupported(model)) return undefined
  if (pinLowEffort) return 'low'
  if (requestedEffort !== undefined) {
    const wanted = String(requestedEffort)
    if (entry && entry.efforts === null) throw new LlmError(`model ${model} has no selectable reasoning efforts`, Err.UNSUPPORTED_REASONING_EFFORT)
    if (entry?.efforts && !entry.efforts.includes(wanted)) throw new LlmError(`reasoning effort ${wanted} is not supported by ${model}`, Err.UNSUPPORTED_REASONING_EFFORT)
    return wanted
  }
  return entry?.efforts ? defaultEffortFor(entry, cfg) : undefined
}
