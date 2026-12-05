// Deferred idle housekeeping: stale presence locks, orphaned MCP processes, and startup cost diagnostics.
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { readJsonCached, statSafe } from '../common/fast-io.ts'
import type { ManagedAccount } from '../common/pool-types.ts'
import { parseCimDate, pidAlive, readProcessTable, readProcessTableAsync, type ProcessRow } from '../runtime/agy/process-table.ts'

export { parseCimDate, pidAlive, readProcessTable, readProcessTableAsync, type ProcessRow }
export interface MaintenanceDeps {
  accounts: () => readonly ManagedAccount[]; sweepStaging: () => number; sweepLogs: () => number
  syncEcosystem?: () => void | Promise<unknown>; log: (msg: string) => void; reapOrphans: boolean; now?: () => number
}

export const PRESENCE_LOCK_MAX_AGE_MS = 24 * 60 * 60 * 1000
const MIN_ORPHAN_AGE_MS = 5 * 60 * 1000
const MCP_SERVER_RE = /(?:^|[\s\\/._-])(?:(?:godot|blender|computer-use|chrome-devtools|playwright|filesystem|github|fetch|memory|sqlite|postgres|context7|sequential-thinking)-mcp|mcp-(?:server|sanitize|proxy)|mcp-sanitize\.mjs|bridge\.mjs)(?:$|\b|[@\s\\/._-])/i
const OWN_SHIM_RE = /(?:^|[\s\\/])(?:mcp-sanitize\.mjs|dsh-agy-link[\\/]dist[\\/]bridge\.mjs)(?:$|[\s"'])/i
const NPX_RE = /(^|[\\/\s])npx(\.cmd)?(\s|$)/i

export const presenceDirOf = (accountDir: string): string => join(accountDir, '.gemini', 'antigravity-cli', 'presence')

export function sweepStalePresenceLocks(accountDir: string, now = Date.now(), maxAgeMs = PRESENCE_LOCK_MAX_AGE_MS): number {
  const dir = presenceDirOf(accountDir)
  let names: string[]
  try { names = readdirSync(dir) } catch { return 0 }
  let removed = 0
  for (const name of names) {
    if (!name.endsWith('.lock')) continue
    const full = join(dir, name), st = statSafe(full)
    if (st?.isFile() && now - st.mtimeMs >= maxAgeMs) try { rmSync(full, { force: true }); removed++ } catch { /* held */ }
  }
  return removed
}

export function pickOrphanMcpProcesses(rows: readonly ProcessRow[], isAlive: (pid: number) => boolean, now = Date.now(), minAgeMs = MIN_ORPHAN_AGE_MS): number[] {
  const pids = new Set(rows.map((r) => r.pid)), out: number[] = []
  for (const r of rows) {
    if (r.pid <= 0 || r.pid === process.pid || r.parentPid === 0) continue
    const own = r.parentPid === 1 && OWN_SHIM_RE.test(r.commandLine)
    if (!own && (pids.has(r.parentPid) || isAlive(r.parentPid))) continue
    if (MCP_SERVER_RE.test(r.commandLine) && r.startedAtMs > 0 && now - r.startedAtMs >= minAgeMs) out.push(r.pid)
  }
  return out
}

export function killOrphan(pid: number): void {
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {})
    else process.kill(pid, 'SIGTERM')
  } catch { /* gone */ }
}

const reapRows = (rows: readonly ProcessRow[], now: number, minAgeMs: number): number[] => {
  const pids = rows.length ? pickOrphanMcpProcesses(rows, pidAlive, now, minAgeMs) : []
  for (const pid of pids) killOrphan(pid)
  return pids
}
export const reapOrphanedMcpServers = (now = Date.now(), minAgeMs = MIN_ORPHAN_AGE_MS): number[] => reapRows(readProcessTable(), now, minAgeMs)
export const reapOrphanedMcpServersAsync = async (now = Date.now(), minAgeMs = MIN_ORPHAN_AGE_MS): Promise<number[]> => reapRows(await readProcessTableAsync(), now, minAgeMs)

function collectMaintenanceSteps(deps: MaintenanceDeps, now: number): { presence: number; staging: number; logs: number } {
  let presence = 0, staging = 0, logs = 0, accounts: readonly ManagedAccount[] = []
  try { accounts = deps.accounts() } catch { /* ignore */ }
  for (const acc of accounts) if (acc.dir && acc.systemHome !== true) try { presence += sweepStalePresenceLocks(acc.dir, now) } catch { /* ignore */ }
  try { staging = deps.sweepStaging() } catch { /* ignore */ }
  try { logs = deps.sweepLogs() } catch { /* ignore */ }
  return { presence, staging, logs }
}

function logSummary(log: (msg: string) => void, r: { presence: number; staging: number; logs: number; reaped: number[] }): void {
  const parts = [
    r.presence > 0 ? `${r.presence} stale presence lock(s)` : '',
    r.staging > 0 ? `${r.staging} staging dir(s)` : '',
    r.logs > 0 ? `${r.logs} old log(s)` : '',
    r.reaped.length > 0 ? `${r.reaped.length} orphaned MCP process(es)` : '',
  ].filter(Boolean)
  if (parts.length > 0) log('[agy-link] maintenance: swept ' + parts.join(', '))
}

export function runMaintenancePass(deps: MaintenanceDeps): { presence: number; staging: number; logs: number; reaped: number[] } {
  const now = (deps.now ?? Date.now)(), base = collectMaintenanceSteps(deps, now)
  let reaped: number[] = []
  if (deps.reapOrphans) try { reaped = reapOrphanedMcpServers(now) } catch { /* ignore */ }
  try { void deps.syncEcosystem?.() } catch { /* ignore */ }
  const result = { ...base, reaped }; logSummary(deps.log, result); return result
}

export async function runMaintenancePassAsync(deps: MaintenanceDeps): Promise<{ presence: number; staging: number; logs: number; reaped: number[] }> {
  const now = (deps.now ?? Date.now)(), base = collectMaintenanceSteps(deps, now)
  let reaped: number[] = []
  if (deps.reapOrphans) try { reaped = await reapOrphanedMcpServersAsync(now) } catch { /* ignore */ }
  try { await deps.syncEcosystem?.() } catch { /* ignore */ }
  const result = { ...base, reaped }; logSummary(deps.log, result); return result
}

export function scheduleBootMaintenance(deps: MaintenanceDeps, options: { initialDelayMs?: number; intervalMs?: number } = {}): () => void {
  let stopped = false, running = false
  const pass = (): void => { if (!stopped && !running) { running = true; void runMaintenancePassAsync(deps).catch(() => undefined).finally(() => { running = false }) } }
  const first = setTimeout(pass, options.initialDelayMs ?? 12_000), timer = setInterval(pass, options.intervalMs ?? 30 * 60_000)
  first.unref?.(); timer.unref?.()
  return () => { stopped = true; clearTimeout(first); clearInterval(timer) }
}

export function describeStartupCost(registryFile: string, accounts: readonly ManagedAccount[], now = Date.now()): string[] {
  const isolated = accounts.filter((a) => !!a.dir && a.systemHome !== true)
  const lines = [`- startup cost: ${accounts.length} pool account(s), ${isolated.length} with an isolated home`]
  let staleLocks = 0
  for (const acc of isolated) {
    try {
      const dir = presenceDirOf(acc.dir!)
      for (const name of readdirSync(dir)) if (name.endsWith('.lock')) { const st = statSafe(join(dir, name)); if (st && now - st.mtimeMs >= PRESENCE_LOCK_MAX_AGE_MS) staleLocks++ }
    } catch { /* no presence dir */ }
  }
  if (staleLocks > 0) lines.push(`  - ${staleLocks} stale presence lock(s) — swept automatically by the deferred maintenance pass`)
  const parsed = readJsonCached<{ mcpServers?: Record<string, unknown> } | null>(registryFile, null)
  const servers = parsed?.mcpServers && typeof parsed.mcpServers === 'object' ? Object.entries(parsed.mcpServers) : []
  if (servers.length === 0) return lines
  lines.push(`- MCP registry: ${servers.length} server(s) forked by EVERY agy spawn (${registryFile})`)
  let unpinned = 0
  for (const [name, entry] of servers) {
    const rec = (entry ?? {}) as { command?: unknown; args?: unknown }
    const cmdline = [typeof rec.command === 'string' ? rec.command : '', ...(Array.isArray(rec.args) ? rec.args.map(String) : [])].join(' ')
    const latest = cmdline.includes('@latest')
    if (latest) unpinned++
    lines.push(`  - ${name}${latest ? ' — @latest re-resolves on every spawn (~1.4 s), pin a version' : NPX_RE.test(cmdline) ? ' — npx (first run may fetch)' : ''}`)
  }
  if (unpinned > 0) lines.push(`  - ${unpinned} unpinned server(s): each boot probe pays the registry lookup again. Pin versions in ${registryFile}.`)
  return lines
}
