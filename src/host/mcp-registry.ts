// Registry-side wiring for the MCP schema doctor and agy mcp_config.json lifecycle.
import { chmodSync, rmSync, unlinkSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { writeFileAtomicSync } from '../common/atomic-write.ts'
import { clearFastIoCaches, readTextCached, statSafe } from '../common/fast-io.ts'
import type { PluginConfig } from '../common/types.ts'
import { SANITIZE_SHIM_NAME, unwrapForeignServers, wrapForeignServers } from './mcp-sanitize.ts'

export const BRIDGE_SERVER_KEY = 'dsh-tools'
export const isBridgeKey = (key: string): boolean => key === BRIDGE_SERVER_KEY || key.startsWith(BRIDGE_SERVER_KEY + '-')
export const sanitizeShimPath = (bridgeScript: string): string => join(dirname(bridgeScript), SANITIZE_SHIM_NAME)
export const mcpServerKey = (port: number): string => BRIDGE_SERVER_KEY + '-' + String(port)

export interface SchemaDoctorOptions { shimScript: string; nodeBin: string; isElectron: boolean; log?: (message: string) => void }
export interface StandaloneDoctorState { doctorRestores?: Array<() => void> }
export interface StandaloneDoctorOptions extends SchemaDoctorOptions { enabled: boolean }
export interface RegistryRestoreInput { file: string; key: string; previous: string | null; writtenBytes: string }

const SEP_RE = /[\\/]/
const isRec = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

function readMcpDoc(file: string): { raw: string; doc: Record<string, unknown>; servers: Record<string, unknown> } | null {
  const raw = readTextCached(file)
  if (raw === null) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    return isRec(parsed) && isRec(parsed.mcpServers) ? { raw, doc: parsed, servers: parsed.mcpServers } : null
  } catch { return null }
}

export function applySchemaDoctor(servers: Record<string, unknown>, opts: SchemaDoctorOptions): string[] {
  if (!statSafe(opts.shimScript)?.isFile()) {
    opts.log?.('[mcp] schema doctor shim missing at ' + opts.shimScript + ' — foreign MCP schemas stay unsanitized')
    return []
  }
  try {
    const { wrapped, skipped } = wrapForeignServers(servers, { shimScript: opts.shimScript, nodeBin: opts.nodeBin, isElectron: opts.isElectron, skipKey: isBridgeKey })
    if (wrapped.length > 0) opts.log?.(`[mcp] schema doctor wraps ${wrapped.length} server(s): ${wrapped.join(',')}`)
    if (skipped.length > 0) opts.log?.(`[mcp] schema doctor left ${skipped.length} server(s) untouched: ${skipped.join(',')}`)
    return wrapped
  } catch (err) { opts.log?.('[mcp] schema doctor skipped: ' + (err instanceof Error ? err.message : String(err))); return [] }
}

export function invalidateToolStateCaches(configFile: string, servers: readonly string[]): string[] {
  if (servers.length === 0) return []
  const mcpRoot = resolve(dirname(configFile), '..', 'antigravity-cli', 'mcp'), cleared: string[] = []
  for (const name of servers) {
    if (!name || name.includes('..') || SEP_RE.test(name)) continue
    const dir = join(mcpRoot, name)
    if (statSafe(dir)) try { rmSync(dir, { recursive: true, force: true }); cleared.push(name) } catch { /* ignore */ }
  }
  return cleared
}

export const unwrapIfOrphaned = (servers: Record<string, unknown>): string[] => Object.keys(servers).some(isBridgeKey) ? [] : unwrapForeignServers(servers)
export const agyConfigHome = (env: NodeJS.ProcessEnv = process.env): string => env.GEMINI_CLI_HOME || env.HOME || homedir()

export function agyMcpConfigPath(override = '', env: NodeJS.ProcessEnv = process.env): string {
  if (override) return override
  const gch = env.GEMINI_CLI_HOME
  if (gch) return basename(gch) === '.gemini' ? join(gch, 'config', 'mcp_config.json') : join(gch, '.gemini', 'config', 'mcp_config.json')
  return join(env.HOME || homedir(), '.gemini', 'config', 'mcp_config.json')
}

export function mcpRegistryTargets(
  cfg: Pick<PluginConfig, 'mcpConfigScope' | 'mcpConfigPath' | 'workspaceRoot'>,
  accountDirs: readonly string[], isolatedHome: (dir: string) => NodeJS.ProcessEnv, cwd: string,
): string[] {
  if (cfg.mcpConfigScope === 'acp') return []
  const targets: string[] = []
  if (cfg.mcpConfigScope === 'global' || cfg.mcpConfigScope === 'both') {
    targets.push(agyMcpConfigPath(cfg.mcpConfigPath), ...accountDirs.map((d) => agyMcpConfigPath('', isolatedHome(d))))
  }
  if (cfg.mcpConfigScope === 'workspace' || cfg.mcpConfigScope === 'both') targets.push(join(cfg.workspaceRoot || cwd, '.mcp.json'))
  return Array.from(new Set(targets))
}

const makeStandaloneRestore = (file: string): (() => void) => () => {
  try {
    const p = readMcpDoc(file)
    if (p && unwrapIfOrphaned(p.servers).length > 0) writePrivateMcpFile(file, JSON.stringify({ ...p.doc, mcpServers: p.servers }, null, 2) + '\n')
  } catch { /* best effort */ }
}

export function syncStandaloneSchemaDoctor(state: StandaloneDoctorState, targets: readonly string[], opts: StandaloneDoctorOptions): void {
  if (state.doctorRestores) for (const undo of state.doctorRestores) undo()
  state.doctorRestores = []
  if (!opts.enabled) { for (const file of targets) makeStandaloneRestore(file)(); return }
  if (!statSafe(opts.shimScript)?.isFile()) return
  for (const file of targets) {
    try {
      const p = readMcpDoc(file)
      if (!p) continue
      const wrapped = applySchemaDoctor(p.servers, opts)
      if (wrapped.length === 0) continue
      const nextBytes = JSON.stringify({ ...p.doc, mcpServers: p.servers }, null, 2) + '\n'
      if (nextBytes !== p.raw) {
        writePrivateMcpFile(file, nextBytes)
        const cleared = invalidateToolStateCaches(file, wrapped)
        if (cleared.length > 0) opts.log?.('[mcp] dropped stale agy tool state for: ' + cleared.join(','))
      }
      state.doctorRestores.push(makeStandaloneRestore(file))
    } catch { /* best effort */ }
  }
}

export function writePrivateMcpFile(file: string, content: string): void {
  writeFileAtomicSync(file, content, 0o600); clearFastIoCaches()
  try { chmodSync(file, 0o600) } catch { /* Windows */ }
}

export function makeRegistryRestore({ file, key, previous, writtenBytes }: RegistryRestoreInput): () => void {
  return () => {
    try {
      const current = readTextCached(file)
      if (current === null) return
      let doc: Record<string, unknown>
      try { const v = JSON.parse(current); if (!v || typeof v !== 'object') return; doc = v as Record<string, unknown> } catch { return }
      const servers = (doc.mcpServers && typeof doc.mcpServers === 'object' ? doc.mcpServers : {}) as Record<string, unknown>
      if (!(key in servers)) return
      if (current === writtenBytes && previous !== null) { writePrivateMcpFile(file, previous); return }
      delete servers[key]; unwrapIfOrphaned(servers)
      if (Object.keys(servers).length === 0 && (current === writtenBytes || Object.keys(doc).every((k) => k === 'mcpServers'))) {
        try { unlinkSync(file); clearFastIoCaches() } catch { /* best effort */ }
        return
      }
      writePrivateMcpFile(file, JSON.stringify({ ...doc, mcpServers: servers }, null, 2) + '\n')
    } catch { /* best effort */ }
  }
}
