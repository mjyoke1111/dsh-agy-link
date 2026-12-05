import { isNonConsumableResultError, type AgyEvent, type RawUsage } from '../common/types.ts'

export type ToolErrorKind = 'missing_file' | 'system_protection' | 'approval' | 'tool_error'
export interface EmittedUsageBuckets { cacheRead: boolean; cacheWrite: boolean }
export const AGY_CALL_PREFIX = 'agytc-'

export function classifyToolError(error: string): ToolErrorKind {
  if (/\b(no such file|file not found|cannot find (?:the )?file|enoent)\b/i.test(error)) return 'missing_file'
  if (/\b(system protection|protected by (?:the )?system|hardcoded.*protection|cannot bypass.*protection)\b/i.test(error)) return 'system_protection'
  if (/\b(permission|denied|denial|approval)\b/i.test(error)) return 'approval'
  return 'tool_error'
}

export const isConsumableResult = (ev: { ok: boolean; response: string; error?: string }): boolean =>
  (ev.ok || ev.response !== '') && !isNonConsumableResultError(ev.ok, ev.error, ev.response)

export function isFinishableEvent(ev: AgyEvent, cutOnTool: boolean): boolean {
  if (ev.kind === 'result' && isConsumableResult(ev)) return true
  return Boolean(cutOnTool && ev.kind === 'step' && ev.stepKind === 'tool' && ev.tool !== undefined
    && (ev.state === 'DONE' || ev.state === 'ERROR' || ev.state === 'CANCELED' || ev.state === 'CANCELLED' || ev.state === 'RUNNING'
      || (ev.state === undefined && (ev.tool.output !== undefined || ev.tool.error !== undefined))))
}

export function selectSpanUsage(pending: RawUsage | null, resultRaw: RawUsage | undefined, anyUsageEmitted: boolean): RawUsage | null {
  if (pending !== null && (hasUsageBreakdown(pending) || !resultRaw || Object.keys(resultRaw).length === 0)) return pending
  if (resultRaw !== undefined && Object.keys(resultRaw).length > 0 && !anyUsageEmitted) return resultRaw
  return null
}

const pos = (v: number | undefined): boolean => typeof v === 'number' && Number.isFinite(v) && v > 0
export const hasUsageBreakdown = (raw: RawUsage): boolean =>
  pos(raw.output_tokens) || pos(raw.cache_read_tokens) || pos(raw.cache_write_tokens) || pos(raw.thinking_tokens) || pos(raw.total_tokens)

export const usageBucketsOf = (raw: RawUsage): EmittedUsageBuckets =>
  ({ cacheRead: raw.cache_read_tokens !== undefined, cacheWrite: raw.cache_write_tokens !== undefined })

export const buildZeroDeltaUsage = (buckets: EmittedUsageBuckets | null): RawUsage | null =>
  buckets === null ? null : { input_tokens: 0, output_tokens: 0, total_tokens: 0, ...(buckets.cacheRead ? { cache_read_tokens: 0 } : {}), ...(buckets.cacheWrite ? { cache_write_tokens: 0 } : {}) }

export function mergeSpanUsage(cur: RawUsage | null, raw: RawUsage, prevGen: { output: number; thinking: number } | undefined, nextOut: number, nextThink: number): RawUsage {
  if (cur === null) return { ...raw }
  const merged: RawUsage = { ...cur }
  if (raw.input_tokens !== undefined) merged.input_tokens = raw.input_tokens
  if (raw.cache_read_tokens !== undefined) merged.cache_read_tokens = raw.cache_read_tokens
  if (raw.cache_write_tokens !== undefined) merged.cache_write_tokens = raw.cache_write_tokens
  if (raw.total_tokens !== undefined) merged.total_tokens = raw.total_tokens
  if (raw.output_tokens !== undefined || cur.output_tokens !== undefined) merged.output_tokens = Math.max(0, (cur.output_tokens ?? 0) - (prevGen?.output ?? 0) + nextOut)
  if (raw.thinking_tokens !== undefined || cur.thinking_tokens !== undefined) merged.thinking_tokens = Math.max(0, (cur.thinking_tokens ?? 0) - (prevGen?.thinking ?? 0) + nextThink)
  return merged
}

export const mirrorCallId = (runId: string, eventIndex: number): string => `${AGY_CALL_PREFIX}${runId}-${eventIndex}`

export function parseMirrorCallId(callId: string): { runId: string; eventIndex: number } | null {
  if (!callId.startsWith(AGY_CALL_PREFIX)) return null
  const rest = callId.slice(AGY_CALL_PREFIX.length)
  if (rest.startsWith('bridge-')) return null
  const hashIdx = rest.indexOf('#'), baseRest = hashIdx >= 0 ? rest.slice(0, hashIdx) : rest, idx = baseRest.lastIndexOf('-')
  if (idx <= 0) return null
  const n = Number(baseRest.slice(idx + 1))
  return Number.isSafeInteger(n) && n >= 0 ? { runId: baseRest.slice(0, idx), eventIndex: n } : null
}
