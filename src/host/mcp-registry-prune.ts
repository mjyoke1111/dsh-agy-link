// Prune dead reverse-bridge entries left behind in agy's mcp_config.json.
import { basename } from 'node:path'
import { readTextCached } from '../common/fast-io.ts'
import { BRIDGE_SERVER_KEY, writePrivateMcpFile } from './mcp-registry.ts'

const DIGITS_RE = /^\d+$/

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  if (pid === process.pid) return true
  try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException)?.code === 'EPERM' }
}

export function pruneBridgeEntries(servers: Record<string, unknown>, keepKey?: string): number {
  let removed = 0
  if (BRIDGE_SERVER_KEY in servers) { delete servers[BRIDGE_SERVER_KEY]; removed++ }
  const prefix = BRIDGE_SERVER_KEY + '-'
  for (const [key, val] of Object.entries(servers)) {
    if (key === keepKey || !key.startsWith(prefix)) continue
    const rawPid = (val as { env?: Record<string, unknown> } | null)?.env?.DSH_MCP_PID
    if (rawPid === undefined || (typeof rawPid === 'string' && DIGITS_RE.test(rawPid) && !isPidAlive(Number(rawPid)))) {
      delete servers[key]
      removed++
    }
  }
  return removed
}

export function pruneDeadBridgeEntries(file: string, log?: (message: string) => void): number {
  const previous = readTextCached(file)
  if (previous === null) return 0
  let root: Record<string, unknown>
  try {
    const parsed = JSON.parse(previous) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 0
    root = parsed as Record<string, unknown>
  } catch { return 0 }
  const servers = root.mcpServers
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return 0
  const removed = pruneBridgeEntries(servers as Record<string, unknown>)
  if (removed === 0) return 0
  try { writePrivateMcpFile(file, JSON.stringify(root, null, 2) + '\n') } catch { return 0 }
  log?.(`[mcp] pruned ${removed} dead bridge entr${removed === 1 ? 'y' : 'ies'} from ${basename(file)}`)
  return removed
}
