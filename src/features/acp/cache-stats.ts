import type { RawUsage } from '../../common/types.ts'

export type CacheMissReason = 'none' | 'new-session' | 'resume' | 'rebuild' | 'account-switch' | 'model-switch' | 'idle' | 'retry' | 'aux' | 'unknown'
export const CACHE_IDLE_TTL_MS = 5 * 60_000

export interface CacheTurnStats {
  inputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; outputTokens: number; contextTokens: number; hitPercent: number | null
}
export interface CacheReasonInput {
  sessionStatus: 'created' | 'resumed' | 'loaded' | 'cached' | 'rebuilt'
  isAux?: boolean; accountSwitched?: boolean; modelSwitched?: boolean; retried?: boolean; idleMs?: number; idleTtlMs?: number
}

export function summarizeCacheTurn(raw: RawUsage | null | undefined): CacheTurnStats | null {
  if (!raw) return null
  const inputTokens = raw.input_tokens ?? 0, cacheReadTokens = raw.cache_read_tokens ?? 0
  const cacheWriteTokens = raw.cache_write_tokens ?? 0, outputTokens = raw.output_tokens ?? 0
  const contextTokens = inputTokens + cacheReadTokens + cacheWriteTokens
  if (contextTokens === 0 && outputTokens === 0) return null
  return { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, contextTokens, hitPercent: contextTokens > 0 ? Math.min(100, (cacheReadTokens / contextTokens) * 100) : null }
}

export function classifyCacheReason(input: CacheReasonInput): CacheMissReason {
  if (input.isAux) return 'aux'
  if (input.accountSwitched) return 'account-switch'
  if (input.sessionStatus === 'rebuilt') return 'rebuild'
  if (input.sessionStatus === 'created') return 'new-session'
  if (input.sessionStatus === 'resumed' || input.sessionStatus === 'loaded') return 'resume'
  if (input.modelSwitched) return 'model-switch'
  if (input.retried) return 'retry'
  if (input.idleMs !== undefined && input.idleMs > (input.idleTtlMs ?? CACHE_IDLE_TTL_MS)) return 'idle'
  return 'none'
}

export function formatCacheTurn(stats: CacheTurnStats | null, reason: CacheMissReason): string {
  if (!stats) return `cache: no-usage reason=${reason}`
  const hit = stats.hitPercent === null ? 'n/a' : stats.hitPercent.toFixed(1) + '%'
  return `cache: hit=${hit} ctx=${stats.contextTokens} in=${stats.inputTokens} cr=${stats.cacheReadTokens} cw=${stats.cacheWriteTokens} out=${stats.outputTokens} reason=${reason}`
}
