import { readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { statSafe } from '../../../common/fast-io.ts'

let agyDbDir = join(homedir(), '.gemini', 'antigravity-cli', 'conversations')
const SAFE_CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/

export const setAgyDbDir = (dir: string): void => { agyDbDir = dir }
export const isSafeConversationId = (id: string): boolean => SAFE_CONVERSATION_ID.test(id)

export function conversationsDirCandidates(accountHome?: string): string[] {
  const dirs: string[] = []
  const push = (d: string) => { if (!dirs.includes(d)) dirs.push(d) }
  if (accountHome) push(join(accountHome, '.gemini', 'antigravity-cli', 'conversations'))
  if (process.env.GEMINI_CLI_HOME) push(join(process.env.GEMINI_CLI_HOME, 'antigravity-cli', 'conversations'))
  push(agyDbDir)
  const home = homedir()
  push(join(home, '.gemini', 'antigravity-cli', 'conversations'))
  const realHome = process.env.USERPROFILE || process.env.HOME || home
  const poolBases = [join(home, '.dsh', 'agy-accounts')]
  if (realHome && realHome !== home) poolBases.push(join(realHome, '.dsh', 'agy-accounts'))
  for (const pb of poolBases) {
    try {
      for (const ent of readdirSync(pb)) if (!ent.startsWith('.')) push(join(pb, ent, '.gemini', 'antigravity-cli', 'conversations'))
    } catch {}
  }
  return dirs
}

export const brainDirCandidates = (accountHome?: string): string[] =>
  conversationsDirCandidates(accountHome).map((d) => join(d, '..', 'brain'))

function firstExisting(dirs: readonly string[], name: string): string | null {
  for (const dir of dirs) {
    const p = join(dir, name)
    if (statSafe(p) !== null) return p
  }
  return null
}

export const findConversationDb = (conversationId: string, accountHome?: string): string | null =>
  isSafeConversationId(conversationId) ? firstExisting(conversationsDirCandidates(accountHome), `${conversationId}.db`) : null

export const findBrainDir = (conversationId: string, accountHome?: string): string | null =>
  isSafeConversationId(conversationId) ? firstExisting(brainDirCandidates(accountHome), conversationId) : null
