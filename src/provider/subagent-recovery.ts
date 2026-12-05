import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Message } from '@deepseek-ai/dsh-llm'
import { readJsonCached, statSafe } from '../common/fast-io.ts'
import type { InterruptedSubagentRecord } from '../host/sessions.ts'
import { findBrainDir } from '../runtime/agy/db/paths.ts'
import { isSyntheticHarnessMessage, isToolResultMessage } from './prompt-text.ts'

export const AUTO_RESUME_CONTINUATION_NOTICE =
  '[the previous turn was interrupted by a host/engine restart — inspect current workspace/file state before repeating side-effecting steps, then continue and finish the interrupted work]'

export const INTERRUPTED_SUBAGENTS_HEADER = '[interrupted Antigravity subagents from the previous turn'

const MAX_INTERRUPTED_SUBAGENTS = 12
const MAX_FIELD_CHARS = 120
const AUTO_RESUME_RPC_PREFIX = 'dsh-auto-resume:'

const isAliveState = (state: string | undefined): boolean => !state || state === 'SUBAGENT_STATE_ALIVE'
const trimField = (value: string | undefined): string | undefined => {
  if (typeof value !== 'string') return undefined
  const clean = value.replace(/\s+/g, ' ').trim()
  return clean ? clean.slice(0, MAX_FIELD_CHARS) : undefined
}

export function isAutoResumeContinuation(messages: readonly Message[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (!m || m.role !== 'user' || isToolResultMessage(m) || isSyntheticHarnessMessage(m)) continue
    const src = (m as { source?: Record<string, unknown> }).source
    if (!src || typeof src !== 'object') return false
    if (src['autoResume'] === true || src['kind'] === 'auto-resume') return true
    return typeof src['rpcId'] === 'string' && src['rpcId'].startsWith(AUTO_RESUME_RPC_PREFIX)
  }
  return false
}

export function scanAliveSubagentsOnDisk(parentConversationId: string | undefined, accountHome?: string): InterruptedSubagentRecord[] {
  if (!parentConversationId) return []
  const brainDir = findBrainDir(parentConversationId, accountHome)
  if (!brainDir) return []
  const subagentsDir = join(brainDir, '.system_generated', 'subagents')
  let files: string[]
  try { files = readdirSync(subagentsDir) } catch { return [] }
  const out: InterruptedSubagentRecord[] = []
  for (const f of files) {
    if (!f.endsWith('.json')) continue
    const fullPath = join(subagentsDir, f)
    if (!statSafe(fullPath)?.isFile()) continue
    const obj = readJsonCached<{ conversationId?: unknown; subagentDescriptor?: { typeName?: unknown; role?: unknown }; state?: unknown } | null>(fullPath, null)
    if (!obj || typeof obj !== 'object') continue
    const rawState = typeof obj.state === 'string' && obj.state.trim() !== '' ? obj.state.trim() : undefined
    if (!isAliveState(rawState)) continue
    const subId = typeof obj.conversationId === 'string' && obj.conversationId ? obj.conversationId : f.slice(0, -5)
    if (!subId) continue
    const role = trimField(typeof obj.subagentDescriptor?.role === 'string' ? obj.subagentDescriptor.role : undefined) ?? 'Worker'
    const typeName = trimField(typeof obj.subagentDescriptor?.typeName === 'string' ? obj.subagentDescriptor.typeName : undefined)
    out.push({ conversationId: subId, role, ...(typeName ? { typeName } : {}) })
    if (out.length >= MAX_INTERRUPTED_SUBAGENTS) break
  }
  return out
}

export function mergeInterruptedSubagents(
  persisted?: readonly InterruptedSubagentRecord[],
  onDisk?: readonly InterruptedSubagentRecord[],
  maxItems = MAX_INTERRUPTED_SUBAGENTS,
): InterruptedSubagentRecord[] {
  const byId = new Map<string, InterruptedSubagentRecord>()
  const add = (rec: InterruptedSubagentRecord): void => {
    const id = trimField(rec.conversationId)
    if (!id) return
    const existing = byId.get(id)
    const role = trimField(rec.role) ?? existing?.role ?? 'Worker'
    const typeName = trimField(rec.typeName) ?? existing?.typeName
    const lastAction = trimField(rec.lastAction) ?? existing?.lastAction
    byId.set(id, { conversationId: id, role, ...(typeName ? { typeName } : {}), ...(lastAction ? { lastAction } : {}) })
  }
  for (const rec of persisted ?? []) add(rec)
  for (const rec of onDisk ?? []) add(rec)
  return [...byId.values()].slice(0, maxItems)
}

export function formatInterruptedSubagentsNotice(records: readonly InterruptedSubagentRecord[]): string {
  if (records.length === 0) return ''
  const lines = records.map((rec) => {
    const meta = rec.typeName ? `type=${rec.typeName}, conversationId=${rec.conversationId}` : `conversationId=${rec.conversationId}`
    const tail = rec.lastAction ? ` — last action: ${rec.lastAction}` : ''
    return `- role="${rec.role}" (${meta})${tail}`
  })
  return [
    `${INTERRUPTED_SUBAGENTS_HEADER} (stopped when the host restarted):`,
    ...lines,
    'Inspect their transcripts/workspace progress before spawning duplicates; message unfinished ones via send_message(conversationId) or re-invoke only what remains incomplete.]',
  ].join('\n')
}
