import type { HostServices } from '../../../host/services.ts'
import { toolSeatsForRun } from '../../../features/orchestration/tool-seats.ts'
import { queryParam, runRoute, sendJson, type RawRes, type RouteRegistrar } from '../respond.ts'

export function register(reg: RouteRegistrar, services: HostServices): void {
  reg({ kind: 'exact', path: '/plugins/agy-link/tool-seats', handler: (req, res) => runRoute(res, async () => {
    if (services.getConfig().showOrchestration === false) {
      sendJson(res as RawRes, 200, { ok: true, disabled: true, seats: {} }); return
    }
    sendJson(res as RawRes, 200, { ok: true, seats: toolSeatsForRun(queryParam(req, 'run')) })
  }) })
}
