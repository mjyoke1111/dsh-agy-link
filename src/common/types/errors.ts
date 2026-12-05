export const SKIP_THOUGHT_SIGNATURE = 'skip_thought_signature_validator'

export function looksLikeContextWindowExceeded(message: string): boolean {
  if (!message) return false
  return /prompt is too long:\s*\d+\s*tokens\s*>\s*\d+\s*maximum/i.test(message)
    || /context[\s_-]*(?:length|window)[\s_-]*(?:exceeded|overflow|limit[\s_-]*exceeded)/i.test(message)
    || /\b(?:maximum|max)(?:\s+(?:allowed|supported))?\s+context\s+(?:length|window)\b/i.test(message)
    || /\b(?:request|prompt|input|messages?)\s+(?:is\s+|are\s+)?too\s+(?:large|long)\s+for\s+(?:(?:this|the)\s+)?(?:model(?:'s)?\s+)?context(?:\s+window)?\b/i.test(message)
    || /\btoken[\s_-]*limit[\s_-]*exceeded\b/i.test(message)
    || /\bexceed(?:s|ed|ing)?\b.{0,40}\b(?:model(?:'s)?\s+)?context(?:\s+(?:length|window))?\b/i.test(message)
    || /\b(?:model(?:'s)?\s+)?context(?:\s+(?:length|window))?\b.{0,40}\bexceed(?:s|ed|ing)?\b/i.test(message)
}

export const Err = {
  AUTH: 'AUTH', INVALID_CREDENTIAL: 'INVALID_CREDENTIAL', AGY_NOT_INSTALLED: 'AGY_NOT_INSTALLED',
  AGY_VERSION_UNSUPPORTED: 'AGY_VERSION_UNSUPPORTED', AGY_ERROR: 'AGY_ERROR', RATE_LIMIT: 'RATE_LIMIT',
  QUOTA: 'QUOTA', ELIGIBILITY: 'ELIGIBILITY', TIMEOUT: 'TIMEOUT', PROCESS_EXIT: 'PROCESS_EXIT',
  INVALID_OUTPUT: 'INVALID_OUTPUT', NETWORK: 'NETWORK', OVERLOADED: 'OVERLOADED',
  UNKNOWN_MODEL: 'UNKNOWN_MODEL', UNSUPPORTED_REASONING_EFFORT: 'UNSUPPORTED_REASONING_EFFORT',
  AUX_DISABLED: 'AUX_DISABLED', BUSY: 'BUSY', EMPTY_RESPONSE: 'EMPTY_RESPONSE',
  CONTEXT_WINDOW_EXCEEDED: 'CONTEXT_WINDOW_EXCEEDED',
} as const
