import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { RawUsage } from '../../common/types.ts'

export function usageFromRaw(raw: RawUsage): TokenUsage {
  const usage: TokenUsage = { inputTokens: raw.input_tokens ?? 0, outputTokens: raw.output_tokens ?? 0 }
  if (raw.cache_read_tokens !== undefined) usage.cacheReadTokens = raw.cache_read_tokens
  if (raw.cache_write_tokens !== undefined) usage.cacheWriteTokens = raw.cache_write_tokens
  if (raw.thinking_tokens !== undefined) usage.reasoningTokens = raw.thinking_tokens
  const known = usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
  const bothCache = usage.cacheReadTokens !== undefined && usage.cacheWriteTokens !== undefined
  const reported = raw.total_tokens
  usage.totalTokens = reported !== undefined && reported >= known && (!bothCache || reported === known) ? reported : known
  return usage
}
