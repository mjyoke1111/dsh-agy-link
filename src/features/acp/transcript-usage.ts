import { homedir } from 'node:os'
import { join } from 'node:path'
import { readTailDelta, statSafe } from '../../common/fast-io.ts'
import type { RawUsage } from '../../common/types.ts'

export interface TranscriptUsageSample { stepKey: string; usage: RawUsage; model?: string }

const USAGE_FIELDS: ReadonlyArray<[keyof RawUsage, readonly string[]]> = [
  ['input_tokens', ['input_tokens', 'inputTokens', 'prompt_tokens']],
  ['output_tokens', ['output_tokens', 'outputTokens', 'completion_tokens']],
  ['cache_read_tokens', ['cache_read_tokens', 'cachedReadTokens', 'cached_content_token_count']],
  ['cache_write_tokens', ['cache_write_tokens', 'cachedWriteTokens']],
  ['thinking_tokens', ['thinking_tokens', 'thoughtTokens', 'thoughts_token_count']],
  ['total_tokens', ['total_tokens', 'totalTokens']],
]
const ALL_COUNTER_KEYS = USAGE_FIELDS.flatMap(([, keys]) => keys)

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const asRec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' ? (v as Record<string, unknown>) : null)

export function extractUsageFromRecord(rec: Record<string, unknown>): RawUsage | null {
  const raw = asRec(rec.usage) ?? asRec(rec.token_usage) ?? asRec(asRec(rec.metadata)?.usage) ?? (ALL_COUNTER_KEYS.some((k) => num(rec[k]) !== undefined) ? rec : null)
  if (!raw) return null
  const out: RawUsage = {}
  for (const [dst, keys] of USAGE_FIELDS) {
    for (const k of keys) { const v = num(raw[k]); if (v !== undefined) { out[dst] = v; break } }
  }
  return out.input_tokens === undefined && out.output_tokens === undefined && out.cache_read_tokens === undefined && out.thinking_tokens === undefined ? null : out
}

export class AcpTranscriptUsageTailer {
  private readonly filePath: string
  private offset = 0; private lastOffset = 0; private lastSize = 0; private lastMtimeMs = 0
  private readonly seenSteps = new Set<string>()

  constructor(conversationId: string, accountHome?: string, explicitPath?: string) {
    this.filePath = explicitPath ?? join(accountHome?.trim() ? accountHome : homedir(), '.gemini', 'antigravity-cli', 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl')
    const st = statSafe(this.filePath)
    if (st?.isFile()) { this.offset = st.size; this.lastOffset = st.size; this.lastSize = st.size; this.lastMtimeMs = st.mtimeMs }
  }

  poll(): TranscriptUsageSample[] {
    const st = statSafe(this.filePath)
    if (!st?.isFile() || (this.offset === this.lastOffset && st.size === this.lastSize && st.mtimeMs === this.lastMtimeMs)) return []
    if (st.size < this.offset) this.offset = 0
    if (st.size === this.offset) { this.lastOffset = this.offset; this.lastSize = st.size; this.lastMtimeMs = st.mtimeMs; return [] }
    const from = this.offset, delta = readTailDelta(this.filePath, from)
    if (!delta) return []
    this.lastSize = delta.size; this.lastMtimeMs = delta.mtimeMs
    const lastNl = delta.text.lastIndexOf('\n')
    if (lastNl < 0) { this.lastOffset = this.offset; return [] }
    const complete = delta.text.slice(0, lastNl + 1)
    this.offset = (delta.size < from ? 0 : from) + Buffer.byteLength(complete, 'utf8')
    this.lastOffset = this.offset
    const samples: TranscriptUsageSample[] = []
    for (let start = 0, nl = complete.indexOf('\n'); nl >= 0; start = nl + 1, nl = complete.indexOf('\n', start)) {
      const line = complete.slice(start, nl).trim()
      if (!line) continue
      const sample = this.parseLine(line)
      if (sample !== null) samples.push(sample)
    }
    return samples
  }

  private parseLine(line: string): TranscriptUsageSample | null {
    let parsed: unknown
    try { parsed = JSON.parse(line) } catch { return null }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const rec = parsed as Record<string, unknown>
    if (typeof rec.type !== 'string' || rec.type.toUpperCase() !== 'PLANNER_RESPONSE') return null
    const status = typeof rec.status === 'string' ? rec.status.toUpperCase() : ''
    if (status !== '' && status !== 'DONE' && status !== 'COMPLETED') return null
    const usage = extractUsageFromRecord(rec)
    if (!usage) return null
    const rawIdx = rec.step_index ?? rec.stepIndex
    const stepKey = rawIdx != null ? `transcript-${String(rawIdx)}` : `transcript-${this.offset}-${this.seenSteps.size}`
    if (this.seenSteps.has(stepKey)) return null
    this.seenSteps.add(stepKey)
    const model = typeof rec.model === 'string' ? rec.model.trim() : ''
    return { stepKey, usage, ...(model ? { model } : {}) }
  }
}

export function flushTranscriptUsageSamples(
  tailer: AcpTranscriptUsageTailer | null,
  append: (ev: { kind: 'step'; stepKey: string; stepKind: 'text'; text: string; state: 'DONE'; usage: RawUsage; raw: { source: 'acp-transcript' } }) => void,
  onSample: (sample: TranscriptUsageSample) => void,
): number {
  if (!tailer) return 0
  const samples = tailer.poll()
  for (const s of samples) { append({ kind: 'step', stepKey: s.stepKey, stepKind: 'text', text: '', state: 'DONE', usage: s.usage, raw: { source: 'acp-transcript' } }); onSample(s) }
  return samples.length
}
