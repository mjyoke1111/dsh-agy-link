import type { Message } from '@deepseek-ai/dsh-llm'
import { elideMiddle, textOf, trimToUtf8Bytes, utf8Bytes } from './prompt-text.ts'

export const REQUEST_HEAD_RESERVE_BYTES = 24_000
const MARKER_SLACK_BYTES = 64

export function protectTrailingRequest(prompt: string, messages: readonly Message[], maxBytes: number): string {
  if (utf8Bytes(prompt) <= maxBytes) return prompt
  let live = ''
  for (let i = messages.length - 1; i >= 0; i--) {
    const raw = textOf(messages[i] as Message)
    const text = raw.trim() && prompt.endsWith(raw) ? raw : raw.trim()
    if (text && prompt.endsWith(text)) { live = text; break }
  }
  if (!live) return prompt
  const liveBytes = utf8Bytes(live), headPart = prompt.slice(0, prompt.length - live.length)
  const minHead = Math.min(REQUEST_HEAD_RESERVE_BYTES, Math.floor(maxBytes / 4))
  if (liveBytes <= maxBytes - minHead) {
    const headBudget = maxBytes - liveBytes - MARKER_SLACK_BYTES
    return (utf8Bytes(headPart) <= headBudget ? headPart : elideMiddle(headPart, headBudget)) + live
  }
  const head = utf8Bytes(headPart) <= minHead ? headPart : trimToUtf8Bytes(headPart, minHead, false)
  return head + elideMiddle(live, maxBytes - utf8Bytes(head) - MARKER_SLACK_BYTES)
}
