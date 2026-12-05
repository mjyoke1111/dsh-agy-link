import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { findBrainDir } from '../runtime/agy/db/paths.ts'

const TAIL_BYTES = 256 * 1024
interface TranscriptRow { type?: unknown; content?: unknown; tool_calls?: unknown }

export const IDLE_GRACE_NO_REPLY_NOTICE =
  '⚠️ Background wait ended without a final reply — the task outcome is unconfirmed and some steps may have run.\n'

function parseRow(line: string): TranscriptRow | null {
  try {
    const p = JSON.parse(line) as unknown
    return p !== null && typeof p === 'object' ? (p as TranscriptRow) : null
  } catch { return null }
}

function readTail(logPath: string): string {
  const size = statSync(logPath).size, start = Math.max(0, size - TAIL_BYTES), length = size - start
  if (length <= 0) return ''
  const buf = Buffer.alloc(length), fd = openSync(logPath, 'r')
  try { readSync(fd, buf, 0, length, start) } finally { closeSync(fd) }
  return buf.toString('utf8')
}

export function recoverFinalReply(conversationId: string, accountHome?: string): string {
  const brainDir = findBrainDir(conversationId, accountHome)
  if (!brainDir) return ''
  const logPath = join(brainDir, '.system_generated', 'logs', 'transcript.jsonl')
  if (!existsSync(logPath)) return ''
  let text: string
  try { text = readTail(logPath) } catch { return '' }
  const rows = text.split('\n').filter((l) => l.trim() !== '')
  let lastUser = -1
  for (let i = 0; i < rows.length; i++) if (parseRow(rows[i]!)?.type === 'USER_INPUT') lastUser = i
  for (let i = rows.length - 1; i > lastUser; i--) {
    const row = parseRow(rows[i]!)
    if (!row || row.type !== 'PLANNER_RESPONSE' || (Array.isArray(row.tool_calls) && row.tool_calls.length > 0)) continue
    if (typeof row.content === 'string' && row.content.trim() !== '') return row.content
  }
  return ''
}
