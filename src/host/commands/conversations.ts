import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { cleanAgyConversations, compactAgyConversations, listAgyConversations, type ConversationsRunnerDeps } from '../../features/conversations/service.ts'
import { err, ok, type CommandContext, type CommandDeps } from './shared.ts'

const USAGE = [
  '**/agy conversations** — Manage locally saved `agy` conversation history and disk usage',
  '- `/agy conversations list [--limit N] [--sort size|age]` — List saved conversations and disk usage',
  '- `/agy conversations clean [--dry-run|--yes] [--older-than 30d] [--min-size 50MB] [--keep-recent N] [id...]` — Preview or prune old conversations (defaults to `--dry-run`)',
  '- `/agy conversations compact [--dry-run] [--undo] [--delete-backups] [id...]` — Compact idle conversations to reclaim disk space',
].join('\n')

const makeDeps = (deps: CommandDeps): ConversationsRunnerDeps => ({
  bin: deps.bin, cfg: deps.cfg,
  resolveAccount: (id) => { const p = deps.pool?.(); if (!p) return undefined; const k = id || p.getActiveAccountId?.('google'); return k ? p.getAccount(k) : undefined },
})

export async function handleConversations(deps: CommandDeps, ctx: CommandContext): Promise<CommandResult> {
  const tokens = ctx.parts.slice(1), action = (tokens[0] ?? 'list').toLowerCase(), rest = tokens.slice(1)
  if (action === 'help' || action === '--help' || action === '-h') return ok(USAGE)
  if (action === 'list') {
    let limit = 20, sort: 'size' | 'age' = 'size'
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--limit' && i + 1 < rest.length) { const n = Number(rest[++i]); if (Number.isInteger(n) && n >= 0 && n <= 500) limit = n }
      else if (rest[i] === '--sort' && i + 1 < rest.length) { const s = rest[++i]!.toLowerCase(); if (s === 'age' || s === 'size') sort = s }
    }
    const res = await listAgyConversations(makeDeps(deps), { limit, sort })
    if (!res.ok) return err(res.error ?? 'Failed to list agy conversations.')
    const header = `**Saved agy Conversations**: ${res.totalCount}${res.totalSize ? ` (${res.totalSize})` : ''}`
    return ok(res.items.length ? [header, '', ...res.items.map((it) => `- \`${it.id}\` · **${it.size}** · ${it.modified} · ${it.status}${it.title ? ` — ${it.title}` : ''}`)].join('\n') : `${header}\n\n_(no saved conversations)_`)
  }
  if (action === 'clean') {
    let dryRun = true, keepRecent: number | undefined, minSize: string | undefined, olderThan: string | undefined
    const ids: string[] = []
    for (let i = 0; i < rest.length; i++) {
      const t = rest[i]!
      if (t === '--yes' || t === '-y') dryRun = false
      else if (t === '--dry-run') dryRun = true
      else if (t === '--keep-recent' && i + 1 < rest.length) keepRecent = Number(rest[++i])
      else if (t === '--min-size' && i + 1 < rest.length) minSize = rest[++i]
      else if (t === '--older-than' && i + 1 < rest.length) olderThan = rest[++i]
      else if (!t.startsWith('-')) ids.push(t)
    }
    const res = await cleanAgyConversations(makeDeps(deps), { dryRun, ...(keepRecent !== undefined ? { keepRecent } : {}), ...(minSize !== undefined ? { minSize } : {}), ...(olderThan !== undefined ? { olderThan } : {}), ...(ids.length ? { ids } : {}) })
    if (!res.ok) return err(res.error ?? 'Failed to clean conversations.')
    return ok(`${res.dryRun ? '**Conversations Clean (Dry Run)** — add `--yes` to apply' : '**Conversations Cleaned**'}\n\n\`\`\`\n${(res.stdout || '(no changes)').trim()}\n\`\`\``)
  }
  if (action === 'compact') {
    let dryRun = false, undo = false, deleteBackups = false
    const ids: string[] = []
    for (const t of rest) {
      if (t === '--dry-run') dryRun = true
      else if (t === '--undo') undo = true
      else if (t === '--delete-backups') deleteBackups = true
      else if (t === '--yes' || t === '-y') dryRun = false
      else if (!t.startsWith('-')) ids.push(t)
    }
    const res = await compactAgyConversations(makeDeps(deps), { dryRun, undo, deleteBackups, ...(ids.length ? { ids } : {}) })
    if (!res.ok) return err(res.error ?? 'Failed to compact conversations.')
    return ok(`${res.dryRun ? '**Conversations Compact (Dry Run)**' : '**Conversations Compacted**'}\n\n\`\`\`\n${(res.stdout || '(no changes)').trim()}\n\`\`\``)
  }
  return err(`Unknown conversations subcommand \`${action}\`.\n\n${USAGE}`)
}
