// Fallback conversation-id discovery by diffing agy's conversations/*.db directory.
import { readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { statSafe } from '../common/fast-io.ts'

export interface DirSnapshot { dir: string; files: Map<string, number> }
export interface DiffOutcome { conversationId: string | null; ambiguous: boolean }

export const defaultConversationsDir = (): string =>
  process.env.DSH_AGY_CONVERSATIONS_DIR ?? join(homedir(), '.gemini', 'antigravity-cli', 'conversations')

export const conversationsDirFor = (accountHome?: string): string =>
  accountHome ? join(accountHome, '.gemini', 'antigravity-cli', 'conversations') : defaultConversationsDir()

export function snapshotConversations(dir = defaultConversationsDir()): DirSnapshot {
  const files = new Map<string, number>()
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.db')) continue
      const st = statSafe(join(dir, name))
      if (st) files.set(name, st.mtimeMs)
    }
  } catch { /* unreadable dir */ }
  return { dir, files }
}

export function diffConversations(before: DirSnapshot, dir = defaultConversationsDir()): DiffOutcome {
  const after = snapshotConversations(dir)
  let only: string | null = null
  for (const name of after.files.keys()) {
    if (before.files.has(name)) continue
    if (only !== null) return { conversationId: null, ambiguous: true }
    only = name
  }
  return { conversationId: only ? only.slice(0, -3) : null, ambiguous: false }
}
