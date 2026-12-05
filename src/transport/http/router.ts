import type { HostServices } from '../../host/services.ts'
import { authorizePluginRequest, type HttpRequestLike } from '../../host/media-route.ts'
import { methodOf, sendJson, type RawRes, type Route, type RouteHandler, type RouteRegistrar, type WebServerLike } from './respond.ts'
import { register as registerStatus } from './routes/status.ts'
import { register as registerSessionView } from './routes/session-view.ts'
import { register as registerPool } from './routes/pool.ts'
import { register as registerAuth } from './routes/auth.ts'
import { register as registerConfig } from './routes/config.ts'
import { register as registerTranslate } from './routes/translate.ts'
import { register as registerMedia } from './routes/media.ts'
import { register as registerEmbed } from './routes/embed.ts'
import { register as registerEcosystem } from './routes/ecosystem.ts'
import { register as registerLease } from './routes/lease.ts'
import { register as registerBtw } from './routes/btw.ts'
import { register as registerOrchestration } from './routes/orchestration.ts'
import { register as registerToolSeats } from './routes/tool-seats.ts'
import { register as registerConversations } from './routes/conversations.ts'
import { register as registerSwarm } from './routes/swarm.ts'

export type { WebServerLike, Route, RouteHandler, RouteRegistrar } from './respond.ts'

const AUTH_EXEMPT_EXACT = new Set([
  '/plugins/agy-link/open',
  '/plugins/agy-link/media',
  '/plugins/agy-link/embed',
  '/plugins/agy-link/mermaid.min.js',
])

const isRouterAuthExempt = (path: string): boolean =>
  AUTH_EXEMPT_EXACT.has(path) || path.startsWith('/plugins/agy-link/lease') || path.startsWith('/plugins/agy-link/assets')

function guardRoute(route: Route, services: HostServices): Route {
  if (isRouterAuthExempt(route.path)) return route
  return {
    ...route,
    handler: (req: unknown, res: unknown) => {
      if (methodOf(req) !== 'OPTIONS') {
        const rejection = authorizePluginRequest(req as HttpRequestLike, services.connection?.())
        if (rejection !== undefined) {
          sendJson(res as RawRes, rejection, { ok: false, error: rejection === 401 ? 'authentication required' : 'cross-origin request denied' })
          return
        }
      }
      route.handler(req, res)
    },
  }
}

export interface RouteTable {
  exact: Map<string, RouteHandler>
  prefix: Array<{ path: string; handler: RouteHandler }>
  lookup(pathname: string): RouteHandler | undefined
}

const ROUTE_MODULES = [
  registerStatus, registerSessionView, registerPool, registerAuth, registerConfig,
  registerTranslate, registerMedia, registerEmbed, registerEcosystem,
  registerOrchestration, registerToolSeats, registerConversations, registerSwarm,
] as const

export function buildRouteTable(services: HostServices, port?: number): { table: RouteTable; routes: Route[]; dispose: () => void } {
  const exact = new Map<string, RouteHandler>()
  const prefix: Array<{ path: string; handler: RouteHandler }> = []
  const routes: Route[] = []
  const reg: RouteRegistrar = (route) => {
    const guarded = guardRoute(route, services)
    routes.push(guarded)
    if (guarded.kind === 'exact') exact.set(guarded.path, guarded.handler)
    else prefix.push({ path: guarded.path, handler: guarded.handler })
  }
  for (const mod of ROUTE_MODULES) mod(reg, services)
  const disposeBtw = registerBtw(reg, services)
  const disposeLease = registerLease(reg, services, port)
  const lookup = (pathname: string): RouteHandler | undefined =>
    exact.get(pathname) ?? prefix.find((p) => pathname === p.path || pathname.startsWith(p.path + '/'))?.handler
  return { table: { exact, prefix, lookup }, routes, dispose: () => { disposeBtw(); disposeLease() } }
}

export function registerRoutes(webServer: WebServerLike, services: HostServices): () => void {
  const { routes, dispose } = buildRouteTable(services, webServer.port)
  const disposers: Array<() => void> = []
  for (const route of routes) {
    const d = webServer.register(route) as unknown as () => void | undefined
    if (typeof d === 'function') disposers.push(d)
  }
  return () => {
    dispose()
    for (const d of disposers) { try { d() } catch {} }
  }
}
