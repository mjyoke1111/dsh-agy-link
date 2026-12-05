import type { Message } from '@deepseek-ai/dsh-llm'
import { extractLeadingAgySlash, formatWithLeadingAgySlash } from './leading-slash.ts'
import { AUTO_RESUME_CONTINUATION_NOTICE } from './subagent-recovery.ts'
import { collectMediaRefs, isMemorySnapshotMessage, isSyntheticHarnessMessage, isToolResultMessage, textOf, utf8Bytes, type MediaRefLike } from './prompt-text.ts'

export const INTERRUPTION_NOTICE =
  '[the previous turn was interrupted before it finished — do not continue or answer that unfinished work; respond only to the newest request below]'

const RE_TRAIL_WS_NL = /[ \t]+\n/g
const RE_MULTI_NL = /\n{3,}/g

export function withInterruptionNotice(prompt: string, budget: number): string {
  const slash = extractLeadingAgySlash(prompt)
  const framed = slash ? formatWithLeadingAgySlash(slash, INTERRUPTION_NOTICE) : `${INTERRUPTION_NOTICE}\n\n${prompt}`
  return utf8Bytes(framed) <= budget ? framed : prompt
}

export function promptIdentity(prompt: string): string {
  let withoutNotice = prompt.indexOf(INTERRUPTION_NOTICE) >= 0 ? prompt.split(INTERRUPTION_NOTICE).join('') : prompt
  if (withoutNotice.indexOf(AUTO_RESUME_CONTINUATION_NOTICE) >= 0) withoutNotice = withoutNotice.split(AUTO_RESUME_CONTINUATION_NOTICE).join('')
  return withoutNotice.replace(RE_TRAIL_WS_NL, '\n').replace(RE_MULTI_NL, '\n\n').trim()
}

export function hasNewHumanTask(messages: readonly Message[]): boolean {
  let lastAssistantIdx = -1
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]?.role === 'assistant') { lastAssistantIdx = i; break }
  for (let i = messages.length - 1; i > lastAssistantIdx; i--) {
    const m = messages[i]
    if (!m || m.role !== 'user' || isToolResultMessage(m) || isSyntheticHarnessMessage(m) || isMemorySnapshotMessage(m)) continue
    if (textOf(m).trim() !== '') return true
    const refs: MediaRefLike[] = []
    collectMediaRefs(m, refs)
    if (refs.length > 0) return true
  }
  return false
}
