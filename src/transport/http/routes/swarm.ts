import type { HostServices } from '../../../host/services.ts'
import { readSwarmStatus, resolveSwarmHomes, type SwarmViewMode } from '../../../host/commands/swarm-status.ts'
import { queryParam, requireMethod, runRoute, sendJson, type RawRes, type RouteRegistrar } from '../respond.ts'

const MAX_WINDOW_MINUTES = 7 * 24 * 60

function parseWindowMinutes(raw: string): number {
  const t = raw.trim()
  const n = /^\d+$/.test(t) ? Number.parseInt(t, 10) : 0
  return n >= 1 ? Math.min(MAX_WINDOW_MINUTES, n) : 90
}

export function register(reg: RouteRegistrar, services: HostServices): void {
  reg({ kind: 'exact', path: '/plugins/agy-link/swarm', handler: (req, res) => {
    if (requireMethod(req, res, 'GET', true)) return
    runRoute(res, async () => {
      const mode: SwarmViewMode = queryParam(req, 'mode').trim().toLowerCase() === 'board' ? 'board' : 'status'
      const windowMinutes = parseWindowMinutes(queryParam(req, 'minutes'))
      const result = readSwarmStatus({ homes: resolveSwarmHomes({ pool: () => services.pool }), mode, windowMinutes })
      sendJson(res as RawRes, result.ok ? 200 : 500, result.ok ? { ok: true, mode, windowMinutes, text: result.text } : { ok: false, error: result.text })
    })
  } })
}
