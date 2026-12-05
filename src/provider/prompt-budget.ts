import type { PluginConfig } from '../common/types.ts'
import { AGY_PROMPT_SAFE_BYTES, AGY_SINGLE_MESSAGE_MAX_BYTES } from './prompt-text.ts'

export const PROMPT_BUDGET_MIN_BYTES = 16_000

export function promptBudgetBytes(cfg: Partial<Pick<PluginConfig, 'promptMaxBytes'>>): number {
  const requested = cfg.promptMaxBytes
  if (typeof requested !== 'number' || !Number.isFinite(requested)) return AGY_PROMPT_SAFE_BYTES
  const bytes = Math.floor(requested)
  return bytes >= PROMPT_BUDGET_MIN_BYTES && bytes <= AGY_SINGLE_MESSAGE_MAX_BYTES ? bytes : AGY_PROMPT_SAFE_BYTES
}
