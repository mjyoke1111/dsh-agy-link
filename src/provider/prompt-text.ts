import type { Message } from '@deepseek-ai/dsh-llm'
import { AGY_LINK_NOTICE_KIND } from '../common/agy-link-source.ts'
import { PROVIDER_ID } from '../common/types.ts'
import { isMirrorToolNotFoundText, MIRROR_TOOL_RELOAD_NOTICE } from '../common/mirror-error.ts'
import { stripNulBytes } from '../host/runner.ts'
import { mediaKindFor, type ImageRefLike, type MediaRefLike } from '../host/media.ts'
export type { MediaRefLike }
export { writeContextTransferFile } from './context-transfer-file.ts'

export type ForeignSource = { source?: { kind?: string; provider?: string; callId?: string; replayState?: unknown } }
export type UnknownBlock = {
  type?: string; text?: string; content?: readonly unknown[]; toolCallId?: unknown; attachment?: unknown
  attachmentId?: unknown; mediaType?: unknown; mimeType?: unknown; name?: unknown; path?: unknown; bytes?: unknown; data?: unknown
}

const MEMORY_SNAPSHOT_SOURCE_KIND = 'dsh-mnemon'
export const ACP_REPORT_SOURCE_KIND = 'plugin:agy-link/acp-report'
export const AGY_SINGLE_MESSAGE_MAX_BYTES = 192_000
export const AGY_PROMPT_SAFE_BYTES = 150_000

const PASSTHROUGH_PLUGIN_KINDS = new Set(['agent-message', 'team-message', 'subagent-settled'])
const SYNTHETIC_SOURCE_KINDS = new Set([
  'time-context', 'skill-catalog', 'runtime-context', 'model-selection', 'system-reminder', 'dsh-session-title-llm',
  'tool-goal', 'plan-mode', 'agent-instructions', 'synthetic', 'tmux-context', 'working-directory', 'ptc-mode',
  'repeat-tool-reminder', 'user-approval', 'working-context', 'tool-catalog',
])
const SYNTHETIC_TEXT_PREFIXES = [
  'Time sampled while preparing', '<system-reminder>', 'Current runtime context', '[model changed:',
  '[conversation so far]', '<goal_complete>', '<goal_blocked>', 'A skill is a reusable set of task-specific instructions',
]
const MULTIMODAL_BLOCK_TYPES = new Set(['image', 'file', 'document', 'pdf', 'audio', 'video', 'attachment'])
const QUOTED_AGY_SLASH_RE =
  /(?<![A-Za-z0-9_./:\\-])\/(goal|plan|compact|schedule|browser|grill-me|teamwork|learn|boost|swarm|btw|fork)(?![A-Za-z0-9_/-])/gi

const sourceKindOf = (m: Message): string | undefined => { const k = (m as unknown as ForeignSource).source?.kind; return typeof k === 'string' ? k : undefined }

export function isToolResultMessage(m: Message): boolean {
  if ((m as { role?: string }).role === 'tool' || (m as unknown as ForeignSource).source?.kind === 'tool') return true
  const c = m.content
  return Array.isArray(c) && c.length > 0 && c.every((b) => (b as UnknownBlock | undefined)?.type === 'tool-result')
}

export function textOf(m: Message): string {
  if (typeof m.content === 'string') return m.content
  const parts: string[] = []
  const walk = (blocks: readonly unknown[] | undefined): void => {
    for (const raw of blocks ?? []) {
      const b = raw as UnknownBlock | undefined
      if (b?.type === 'text' && typeof b.text === 'string' && b.text !== '') parts.push(b.text)
      else if (b?.type === 'tool-result' && Array.isArray(b.content)) walk(b.content)
    }
  }
  walk(m.content as readonly unknown[] | undefined)
  return parts.join('\n')
}

export function isForeignAssistant(m: Message, currentConvId?: string): boolean {
  if (m.role !== 'assistant') return false
  const src = (m as unknown as ForeignSource).source
  if (!src || src.provider !== PROVIDER_ID) return true
  if (currentConvId && src.replayState && typeof src.replayState === 'object') {
    const cid = (src.replayState as { response?: { conversationId?: unknown } }).response?.conversationId
    if (typeof cid === 'string' && cid !== '' && cid !== currentConvId) return true
  }
  return false
}

export const isAcpReportMessage = (m: Message): boolean => sourceKindOf(m) === ACP_REPORT_SOURCE_KIND
export const isMemorySnapshotMessage = (m: Message): boolean => sourceKindOf(m) === MEMORY_SNAPSHOT_SOURCE_KIND

export function snapshotSource(message: Message): string | undefined {
  const s = message.source as { kind?: string; form?: string; plugin?: string } | undefined
  if (message.role !== 'user' || !s?.kind || s.kind === 'user') return
  if (s.kind === 'runtime-context' || s.form === 'snapshot') return JSON.stringify([s.kind, s.plugin])
}

export function isSyntheticHarnessMessage(m: Message): boolean {
  if (isToolResultMessage(m)) return false
  if (snapshotSource(m)) return true
  const src = (m as unknown as ForeignSource).source, kind = src?.kind
  if (kind && kind !== 'user') {
    const bare = kind.startsWith('plugin:') ? kind.slice(7) : kind
    if (PASSTHROUGH_PLUGIN_KINDS.has(bare) || kind === ACP_REPORT_SOURCE_KIND || kind === AGY_LINK_NOTICE_KIND || kind === MEMORY_SNAPSHOT_SOURCE_KIND) return false
    if (SYNTHETIC_SOURCE_KINDS.has(kind) || kind.endsWith('-working-context') || kind.endsWith('-tool-catalog') || kind.startsWith('plugin:')) return true
    const form = (src as { form?: string }).form
    if (form === 'snapshot' || form === 'catalog') return true
  }
  const text = textOf(m).trim()
  if (!text) return false
  const c0 = text.charCodeAt(0)
  if (c0 !== 84 && c0 !== 60 && c0 !== 67 && c0 !== 91 && c0 !== 65) return false
  for (let i = 0; i < SYNTHETIC_TEXT_PREFIXES.length; i++) if (text.startsWith(SYNTHETIC_TEXT_PREFIXES[i]!)) return true
  return kind !== 'user' && text.startsWith('[Working Context:')
}

export const isRealUserMessage = (m: Message): boolean =>
  (m as { role?: string }).role === 'user' && !isToolResultMessage(m) && !isSyntheticHarnessMessage(m) && textOf(m).trim() !== ''

export function latestUserTaskText(messages: readonly Message[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (!m || m.role !== 'user' || isSyntheticHarnessMessage(m) || sourceKindOf(m) === MEMORY_SNAPSHOT_SOURCE_KIND || isToolResultMessage(m)) continue
    const text = textOf(m)
    return text.trim() ? text : ''
  }
  return ''
}

export function latestUserMessageAny(messages: readonly Message[]): string {
  let lastAssistantIdx = -1
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]?.role === 'assistant') { lastAssistantIdx = i; break }
  for (let i = messages.length - 1; i > lastAssistantIdx; i--) {
    const m = messages[i]
    if (!m || m.role !== 'user' || isToolResultMessage(m)) continue
    const text = textOf(m)
    if (text.trim() !== '') return text
  }
  return ''
}

function mediaRefFromBlock(b: UnknownBlock): MediaRefLike | null {
  const src = b.attachment && typeof b.attachment === 'object' ? (b.attachment as Record<string, unknown>) : (b as Record<string, unknown>)
  const mediaType = (typeof src.mediaType === 'string' ? src.mediaType : typeof src.mimeType === 'string' ? src.mimeType : '') || (b.type === 'pdf' ? 'application/pdf' : '')
  if (!mediaType || mediaKindFor(mediaType) === null) return null
  const rawPath = typeof src.path === 'string' ? src.path : undefined, rawName = typeof src.name === 'string' ? src.name : undefined
  const id = typeof src.attachmentId === 'string' && src.attachmentId ? src.attachmentId : (rawPath ?? (rawName ? `${rawName}:${mediaType}` : ''))
  if (!id) return null
  return {
    attachmentId: id, mediaType,
    ...(typeof src.bytes === 'number' ? { bytes: src.bytes } : {}), ...(typeof src.width === 'number' ? { width: src.width } : {}),
    ...(typeof src.height === 'number' ? { height: src.height } : {}), ...(rawName !== undefined ? { name: rawName } : {}),
    ...(rawPath !== undefined ? { path: rawPath } : {}), ...(src.data instanceof Uint8Array || typeof src.data === 'string' ? { data: src.data } : {}),
  }
}

function walkBlocks(blocks: readonly unknown[] | undefined, fn: (b: UnknownBlock) => void): void {
  for (const raw of blocks ?? []) {
    const b = raw as UnknownBlock | undefined
    if (!b) continue
    if (b.type === 'tool-result' && Array.isArray(b.content)) walkBlocks(b.content, fn)
    else fn(b)
  }
}

const collectImageRefs = (m: Message, out: ImageRefLike[]): void => walkBlocks(m.content as readonly unknown[] | undefined, (b) => {
  if (b.type !== 'image') return
  if (b.attachment && typeof b.attachment === 'object') out.push(b.attachment as ImageRefLike)
  else if (typeof b.attachmentId === 'string') out.push(b as unknown as ImageRefLike)
})

export const collectMediaRefs = (m: Message, out: MediaRefLike[]): void => walkBlocks(m.content as readonly unknown[] | undefined, (b) => {
  if (typeof b.type === 'string' && MULTIMODAL_BLOCK_TYPES.has(b.type)) { const ref = mediaRefFromBlock(b); if (ref) out.push(ref) }
})

function collectUnsentRefs<T extends { attachmentId?: string }>(
  messages: readonly Message[], trailingUser: readonly Message[], fromIdx: number, sentIds: readonly string[], collect: (m: Message, out: T[]) => void,
): T[] {
  const sent = new Set(sentIds), seen = new Set<string>(), out: T[] = []
  const push = (m: Message): void => {
    const refs: T[] = []
    collect(m, refs)
    for (const r of refs) {
      const id = r.attachmentId
      if (typeof id === 'string' && id && !sent.has(id) && !seen.has(id)) { seen.add(id); out.push(r) }
    }
  }
  for (const m of trailingUser) push(m)
  for (let i = Math.max(0, Math.min(fromIdx, messages.length)); i < messages.length; i++) {
    const m = messages[i]
    if (m && m.role === 'user' && !isToolResultMessage(m)) push(m)
  }
  return out
}

export const collectUnsentMediaRefs = (messages: readonly Message[], trailingUser: readonly Message[], fromIdx: number, sentIds: readonly string[]): MediaRefLike[] =>
  collectUnsentRefs(messages, trailingUser, fromIdx, sentIds, collectMediaRefs)

export const collectUnsentImageRefs = (messages: readonly Message[], trailingUser: readonly Message[], fromIdx: number, sentIds: readonly string[]): ImageRefLike[] =>
  collectUnsentRefs(messages, trailingUser, fromIdx, sentIds, collectImageRefs)

export const defuseQuotedSlashCommands = (text: string): string => (text.indexOf('/') >= 0 ? text.replace(QUOTED_AGY_SLASH_RE, '/ $1') : text)
export const utf8Bytes = (s: string): number => Buffer.byteLength(s, 'utf8')

export function trimToUtf8Bytes(s: string, maxBytes: number, note = true): string {
  if (maxBytes <= 0) return ''
  if (s.length * 3 <= maxBytes || utf8Bytes(s) <= maxBytes) return s
  const marker = note ? '\n…[truncated]' : '', budget = Math.max(0, maxBytes - utf8Bytes(marker))
  let lo = 0, hi = s.length
  while (lo < hi) { const mid = (lo + hi + 1) >>> 1; if (utf8Bytes(s.slice(0, mid)) <= budget) lo = mid; else hi = mid - 1 }
  if (lo > 0) { const cc = s.charCodeAt(lo - 1); if (cc >= 0xd800 && cc <= 0xdbff) lo-- }
  return s.slice(0, lo) + marker
}

export function elideMiddle(text: string, capBytes: number): string {
  if (capBytes <= 0) return ''
  const totalBytes = utf8Bytes(text)
  if (totalBytes <= capBytes) return text
  const half = Math.max(1, Math.floor((capBytes - 24) / 2))
  let lo = 0, hi = text.length
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (utf8Bytes(text.slice(mid)) <= half) hi = mid; else lo = mid + 1 }
  if (lo > 0 && lo < text.length && text.charCodeAt(lo) >= 0xdc00 && text.charCodeAt(lo) <= 0xdfff) lo++
  return `${trimToUtf8Bytes(text, half, false)}\n…[elided ${totalBytes - capBytes}B]…\n${text.slice(lo)}`
}

export const wrapLiveRequest = (live: string): string =>
  live.trim() === '' ? '' : `[CURRENT REQUEST — answer this and only this; everything after it is background history]\n${live}\n[/CURRENT REQUEST]\n\n`

export interface DigestBudget {
  maxBytes?: number; maxLineBytes?: number; toolLineBytes?: number
  includeTaskLine?: boolean; attachmentsByMessage?: ReadonlyMap<Message, readonly string[]>
}

const digestLabel = (m: Message): string =>
  isToolResultMessage(m) ? 'Tool result: ' : isAcpReportMessage(m) ? 'Assistant (background report): ' : m.role === 'user' ? 'User: ' : 'Assistant: '

export function buildDigest(messages: readonly Message[], fromIdx: number, maxChars: number, budgetOpts: DigestBudget = {}): string {
  const perLineCap = budgetOpts.maxLineBytes
  const toolLineCap = budgetOpts.toolLineBytes ?? (perLineCap === undefined ? 800 : Math.min(800, perLineCap))
  const capLine = (l: string): string => (perLineCap !== undefined && utf8Bytes(l) > perLineCap ? trimToUtf8Bytes(l, perLineCap) : l)
  const taskText = stripNulBytes(latestUserTaskText(messages.slice(fromIdx)))
  const taskLine = budgetOpts.includeTaskLine !== false && taskText ? 'User: ' + taskText : ''
  const otherLines: string[] = []
  for (let i = fromIdx; i < messages.length; i++) {
    const m = messages[i]
    if (!m || m.role === 'system' || isSyntheticHarnessMessage(m)) continue
    const rawText = stripNulBytes(textOf(m)), isTool = isToolResultMessage(m)
    const media: MediaRefLike[] = []
    if (m.role === 'user' && !isTool) collectMediaRefs(m, media)
    const attBlock = [
      ...media.filter((r) => r.mediaType.startsWith('image/')).map((r) => '[earlier image attachment: ' + JSON.stringify(r.name ?? 'image') + ']'),
      ...(budgetOpts.attachmentsByMessage?.get(m) ?? []),
    ].join('\n')
    const text = rawText && attBlock ? `${rawText}\n${attBlock}` : (rawText || attBlock)
    if (!text || (taskLine && !isTool && m.role === 'user' && rawText === taskText && !attBlock)) continue
    const safe = isTool && isMirrorToolNotFoundText(text) ? MIRROR_TOOL_RELOAD_NOTICE : defuseQuotedSlashCommands(text)
    otherLines.push(capLine(digestLabel(m) + (isTool ? elideMiddle(safe, toolLineCap) : safe)))
  }
  let budget = maxChars, taskPart = ''
  if (taskLine) {
    if (taskLine.length > budget) { taskPart = taskLine.slice(0, Math.max(0, budget)); budget = 0 }
    else { taskPart = taskLine; budget -= taskLine.length }
  }
  const kept: string[] = []
  for (let i = otherLines.length - 1; i >= 0 && budget > 0; i--) {
    const l = otherLines[i]!
    if (l.length > budget) { kept.unshift(l.slice(0, Math.max(0, budget))); break }
    kept.unshift(l); budget -= l.length
  }
  if (taskPart) kept.push(taskPart)
  if (kept.length === 0) return ''
  const header = '[conversation so far]\n', footer = '\n[end of conversation so far]\n\n'
  if (budgetOpts.maxBytes !== undefined) {
    const ceiling = Math.max(0, budgetOpts.maxBytes), overhead = utf8Bytes(header) + utf8Bytes(footer), minKeep = taskPart ? 1 : 0
    let total = overhead + kept.reduce((n, l) => n + utf8Bytes(l), 0) + Math.max(0, kept.length - 1) * 2
    while (total > ceiling && kept.length > minKeep) total -= utf8Bytes(kept.shift()!) + 2
    if (total > ceiling && kept.length > 0) kept[kept.length - 1] = trimToUtf8Bytes(kept[kept.length - 1]!, Math.max(0, ceiling - overhead), false)
  }
  return header + kept.join('\n\n') + footer
}
