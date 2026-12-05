import type { Message } from '@deepseek-ai/dsh-llm'
import { isSyntheticHarnessMessage, isToolResultMessage } from './prompt-text.ts'

export function lastHistoryIndex(messages: readonly Message[]): number {
  let pendingUser = false
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role === 'assistant' || (pendingUser && isToolResultMessage(m))) return i
    if (m.role === 'user' && !isToolResultMessage(m) && !isSyntheticHarnessMessage(m)) pendingUser = true
  }
  return -1
}
