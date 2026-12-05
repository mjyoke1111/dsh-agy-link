import type { HostServices } from '../../../host/services.ts'
import { readBody, requireMethod, runRoute, sendJson, strField, type RawRes, type RouteRegistrar } from '../respond.ts'

const panelWorkspaceRoots = (services: HostServices): string[] =>
  typeof services.activeCwds === 'function' ? services.activeCwds().filter((c): c is string => typeof c === 'string' && c.trim() !== '') : []

function withEco(
  services: HostServices,
  req: unknown,
  res: unknown,
  method: 'GET' | 'POST',
  fn: (eco: NonNullable<HostServices['ecosystem']>, raw: RawRes) => Promise<void> | void,
): void {
  if (requireMethod(req, res, method)) return
  runRoute(res, async () => {
    const eco = services.ecosystem
    if (!eco) { sendJson(res as RawRes, 503, { ok: false, error: 'ecosystem service unavailable' }); return }
    await fn(eco, res as RawRes)
  })
}

export function register(reg: RouteRegistrar, services: HostServices): void {
  reg({ kind: 'exact', path: '/plugins/agy-link/ecosystem', handler: (req, res) => withEco(services, req, res, 'GET', (eco, raw) => {
    sendJson(raw, 200, { ok: true, ...eco.inspect(undefined, panelWorkspaceRoots(services)) })
  }) })
  reg({ kind: 'exact', path: '/plugins/agy-link/ecosystem/sync', handler: (req, res) => withEco(services, req, res, 'POST', async (eco, raw) => {
    await readBody(req)
    const report = typeof eco.syncAllAsync === 'function' ? await eco.syncAllAsync({ force: true }) : eco.syncAll({ force: true })
    sendJson(raw, 200, { ok: true, report, snapshot: eco.inspect(undefined, panelWorkspaceRoots(services)) })
  }) })
  reg({ kind: 'exact', path: '/plugins/agy-link/ecosystem/plugin', handler: (req, res) => withEco(services, req, res, 'POST', async (eco, raw) => {
    const body = await readBody(req, true)
    if (body.__invalidJson === true) { sendJson(raw, 400, { error: 'invalid JSON body' }); return }
    const id = strField(body, 'id', true)
    if (!id || typeof body.enabled !== 'boolean') { sendJson(raw, 400, { error: 'id (string) and enabled (boolean) are required' }); return }
    try { sendJson(raw, 200, { ok: true, snapshot: eco.setPluginEnabled(id, body.enabled) }) }
    catch (e) { sendJson(raw, 400, { error: e instanceof Error ? e.message : String(e) }) }
  }) })
}
