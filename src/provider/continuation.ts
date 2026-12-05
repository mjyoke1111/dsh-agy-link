import type { Message } from '@deepseek-ai/dsh-llm'
import { parseMirrorCallId } from '../host/recording.ts'
import { isSyntheticHarnessMessage, isToolResultMessage, type ForeignSource, type UnknownBlock } from './prompt-text.ts'

export function toolCallIdOf(m: Message): string | null {
  const direct = (m as { toolCallId?: unknown }).toolCallId
  if (typeof direct === 'string' && direct !== '') return direct
  const src = (m as unknown as ForeignSource).source
  if (typeof src?.callId === 'string' && src.callId !== '') return src.callId
  for (const raw of (m.content as readonly UnknownBlock[] | undefined) ?? []) {
    if (raw?.type === 'tool-result' && typeof raw.toolCallId === 'string' && raw.toolCallId !== '') return raw.toolCallId
  }
  return null
}

export function detectContinuation(messages: readonly Message[]): { runId: string; eventIndex: number } | null {
  let i = messages.length - 1
  while (i >= 0) {
    const role = (messages[i] as unknown as { role?: string }).role
    if (role === 'system' || role === 'developer') { i--; continue }
    if (role !== 'user' || !isSyntheticHarnessMessage(messages[i] as Message)) break
    i--
  }
  const last = messages[i]
  if (!last) return null
  const role = (last as { role?: string }).role
  if ((role !== 'user' && role !== 'tool') || !isToolResultMessage(last)) return null
  const callId = toolCallIdOf(last)
  return callId === null ? null : parseMirrorCallId(callId)
}
