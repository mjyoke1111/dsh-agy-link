// GET /plugins/agy-link/swarm?mode=status|board&minutes=90
//
// Read-only Antigravity swarm status & board snapshot across all managed
// pool account homes plus the default home directory.
import type { HostServices } from '../../../host/services.ts'
import { readSwarmStatus, resolveSwarmHomes, type SwarmViewMode } from '../../../host/commands/swarm-status.ts'
import { methodOf, queryParam, runRoute, sendJson, type RawRes, type RouteRegistrar } from '../respond.ts'

const DEFAULT_WINDOW_MINUTES = 90
const MIN_WINDOW_MINUTES = 1
const MAX_WINDOW_MINUTES = 7 * 24 * 60

function parseMode(raw: string): SwarmViewMode {
  return raw.trim().toLowerCase() === 'board' ? 'board' : 'status'
}

function parseWindowMinutes(raw: string): number {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return DEFAULT_WINDOW_MINUTES
  const parsed = Number.parseInt(trimmed, 10)
  if (!Number.isFinite(parsed) || parsed < MIN_WINDOW_MINUTES) return DEFAULT_WINDOW_MINUTES
  return Math.min(MAX_WINDOW_MINUTES, parsed)
}

function handleSwarm(services: HostServices, req: unknown, res: unknown): void {
  if (methodOf(req) !== 'GET') {
    sendJson(res as RawRes, 405, { ok: false, error: 'GET only' })
    return
  }
  runRoute(res, async () => {
    const mode = parseMode(queryParam(req, 'mode'))
    const windowMinutes = parseWindowMinutes(queryParam(req, 'minutes'))
    const homes = resolveSwarmHomes({ pool: () => services.pool })
    const result = readSwarmStatus({ homes, mode, windowMinutes })
    if (!result.ok) {
      sendJson(res as RawRes, 500, { ok: false, error: result.text })
      return
    }
    sendJson(res as RawRes, 200, {
      ok: true,
      mode,
      windowMinutes,
      text: result.text,
    })
  })
}

export function register(reg: RouteRegistrar, services: HostServices): void {
  reg({
    kind: 'exact',
    path: '/plugins/agy-link/swarm',
    handler: (req, res) => handleSwarm(services, req, res),
  })
}
