import type { ManagedAccount } from '../../common/pool-types.ts'
import type { PluginConfig } from '../../common/types.ts'
import { probeProcess, type RunOutcome } from '../../runtime/agy/process.ts'
import { buildAgyEnv } from '../../runtime/net/account-env.ts'

export interface AgyConversationItem { id: string; size: string; modified: string; status: string; title: string }
export interface AgyConversationListResult { ok: boolean; totalCount: number; totalSize: string; items: AgyConversationItem[]; raw: string; error?: string }
export interface AgyConversationActionResult { ok: boolean; dryRun: boolean; stdout: string; stderr: string; error?: string }
export interface ConversationsRunnerDeps {
  bin: () => string | null
  cfg: () => PluginConfig
  resolveAccount?: (accountId?: string) => ManagedAccount | undefined
  run?: (bin: string, args: readonly string[], timeoutMs: number, env: NodeJS.ProcessEnv, preemptAutoUpdate: boolean) => Promise<RunOutcome>
}

export const isValidConversationId = (id: string): boolean => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id)
export const isValidDurationArg = (val: string): boolean => /^\d+(?:[smhdw])$/i.test(val.trim())
export const isValidMinSizeArg = (val: string): boolean => /^\d+(?:\.\d+)?(?:[KMGT]?B)$/i.test(val.trim().replace(/\s+/g, ''))

export function parseConversationsList(stdout: string): { totalCount: number; totalSize: string; items: AgyConversationItem[] } {
  let totalCount = 0, totalSize = ''
  const items: AgyConversationItem[] = []
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || /^ID\s+SIZE\s+MODIFIED\s+STATUS/i.test(line) || /^Showing\s+\d+\s+of\s+\d+/i.test(line)) continue
    const summary = /^Saved conversations:\s*(\d+)(?:\s*\(total\s+([^)]+)\))?/i.exec(line)
    if (summary) { totalCount = Number(summary[1]) || 0; totalSize = (summary[2] ?? '').trim(); continue }
    const row = /^(\S+)\s+(\d+(?:\.\d+)?\s*[KMGT]?B)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+(\S+)(?:\s+(.*))?$/i.exec(line)
    if (row) items.push({ id: row[1]!, size: row[2]!.replace(/\s+/g, ' ').trim(), modified: row[3]!.trim(), status: row[4]!.trim(), title: (row[5] ?? '').trim() })
  }
  return { totalCount: totalCount || items.length, totalSize, items }
}

async function execConversations(deps: ConversationsRunnerDeps, args: readonly string[], timeoutMs: number, accountId?: string): Promise<{ res: RunOutcome } | { error: string }> {
  const bin = deps.bin()
  if (!bin) return { error: 'agy binary not found' }
  const account = deps.resolveAccount?.(accountId), cfg = deps.cfg()
  const env = buildAgyEnv({ ...(account ? { account } : {}), cfg, telemetryFlags: cfg.disableTelemetry })
  const runner = deps.run ?? ((b, a, t, e, p) => probeProcess(b, a, t, undefined, e, p))
  try { return { res: await runner(bin, ['conversations', ...args], timeoutMs, env, cfg.suppressAgyAutoUpdate) } }
  catch (e) { return { error: e instanceof Error ? e.message : String(e) } }
}

async function runAction(deps: ConversationsRunnerDeps, sub: 'clean' | 'compact', args: string[], dryRun: boolean, timeoutMs: number, idsRaw: readonly string[] | undefined, accountId?: string): Promise<AgyConversationActionResult> {
  const ids = (idsRaw ?? []).map((x) => x.trim()).filter(Boolean)
  for (const id of ids) if (!isValidConversationId(id)) return { ok: false, dryRun, stdout: '', stderr: '', error: `invalid conversation id: ${id}` }
  const out = await execConversations(deps, [sub, dryRun ? '--dry-run' : '--yes', ...args, ...ids], timeoutMs, accountId)
  if ('error' in out) return { ok: false, dryRun, stdout: '', stderr: '', error: out.error }
  const ok = out.res.code === 0
  return { ok, dryRun, stdout: out.res.stdout, stderr: out.res.stderrTail, ...(!ok ? { error: out.res.stderrTail.trim() || `agy conversations ${sub} exited with code ${String(out.res.code)}` } : {}) }
}

export async function listAgyConversations(deps: ConversationsRunnerDeps, opts: { limit?: number; sort?: 'size' | 'age'; accountId?: string } = {}): Promise<AgyConversationListResult> {
  const limit = opts.limit !== undefined && Number.isInteger(opts.limit) && opts.limit >= 0 && opts.limit <= 500 ? opts.limit : 50
  const out = await execConversations(deps, ['list', '--limit', String(limit), '--sort', opts.sort === 'age' ? 'age' : 'size'], 20_000, opts.accountId)
  if ('error' in out) return { ok: false, totalCount: 0, totalSize: '', items: [], raw: '', error: out.error }
  if (out.res.code !== 0 && !out.res.stdout.trim()) return { ok: false, totalCount: 0, totalSize: '', items: [], raw: out.res.stdout, error: out.res.stderrTail.trim() || `agy conversations list exited with code ${String(out.res.code)}` }
  return { ok: true, ...parseConversationsList(out.res.stdout), raw: out.res.stdout }
}

export async function cleanAgyConversations(deps: ConversationsRunnerDeps, opts: { dryRun?: boolean; keepRecent?: number; minSize?: string; olderThan?: string; ids?: readonly string[]; accountId?: string } = {}): Promise<AgyConversationActionResult> {
  const dryRun = opts.dryRun !== false, args: string[] = []
  const fail = (error: string): AgyConversationActionResult => ({ ok: false, dryRun, stdout: '', stderr: '', error })
  if (opts.keepRecent !== undefined) {
    if (!Number.isInteger(opts.keepRecent) || opts.keepRecent < 0 || opts.keepRecent > 10_000) return fail('keepRecent must be an integer between 0 and 10000')
    args.push('--keep-recent', String(opts.keepRecent))
  }
  if (opts.minSize?.trim()) {
    const norm = opts.minSize.trim().replace(/\s+/g, '')
    if (!isValidMinSizeArg(norm)) return fail('minSize must look like 50MB or 1GB')
    args.push('--min-size', norm)
  }
  if (opts.olderThan?.trim()) {
    const norm = opts.olderThan.trim()
    if (!isValidDurationArg(norm)) return fail('olderThan must look like 30d, 2w, or 24h')
    args.push('--older-than', norm)
  }
  const hasIds = (opts.ids ?? []).some((x) => x.trim() !== '')
  if (!hasIds && !opts.olderThan && !opts.minSize && opts.keepRecent === undefined) return fail('specify ids, olderThan, minSize, or keepRecent')
  return runAction(deps, 'clean', args, dryRun, 60_000, opts.ids, opts.accountId)
}

export async function compactAgyConversations(deps: ConversationsRunnerDeps, opts: { dryRun?: boolean; undo?: boolean; deleteBackups?: boolean; ids?: readonly string[]; accountId?: string } = {}): Promise<AgyConversationActionResult> {
  const args = [...(opts.undo ? ['--undo'] : []), ...(opts.deleteBackups ? ['--delete-backups'] : [])]
  return runAction(deps, 'compact', args, opts.dryRun === true, 120_000, opts.ids, opts.accountId)
}
