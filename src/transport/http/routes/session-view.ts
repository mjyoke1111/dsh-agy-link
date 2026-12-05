import type { HostServices } from '../../../host/services.ts'
import { resolveSessionView } from '../../../host/session-view.ts'
import { queryParam, runRoute, sendJsonWithEtag, type RawRes, type RouteRegistrar } from '../respond.ts'

export function register(reg: RouteRegistrar, services: HostServices): void {
  reg({ kind: 'exact', path: '/plugins/agy-link/session-view', handler: (req, res) => runRoute(res, async () => {
    sendJsonWithEtag(req, res as RawRes, 200, resolveSessionView(services, queryParam(req, 'session')))
  }) })
}
