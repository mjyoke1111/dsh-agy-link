import type { HostServices } from '../../../host/services.ts'
import { snapshotOrchestration } from '../../../features/orchestration/live.ts'
import { queryParam, runRoute, sendJson, sendJsonWithEtag, type RawRes, type RouteRegistrar } from '../respond.ts'

export function register(reg: RouteRegistrar, services: HostServices): void {
  reg({ kind: 'exact', path: '/plugins/agy-link/orchestration', handler: (req, res) => runRoute(res, async () => {
    if (services.getConfig().showOrchestration === false) {
      sendJson(res as RawRes, 200, { ok: true, disabled: true, orchestration: null }); return
    }
    sendJsonWithEtag(req, res as RawRes, 200, { ok: true, orchestration: snapshotOrchestration(queryParam(req, 'session')) })
  }) })
}
