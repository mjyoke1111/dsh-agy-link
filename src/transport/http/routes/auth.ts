import { homedir } from 'node:os'
import { resolve, sep } from 'node:path'
import type { HostServices } from '../../../host/services.ts'
import { defaultPoolDir } from '../../../domain/accounts/paths.ts'
import { validateProxyUrl } from '../../../common/proxy-validate.ts'
import { optStr, postJson, runRoute, sendJson, strField, type RawRes, type RouteRegistrar } from '../respond.ts'
import { detectSystemProxy } from '../../../host/wincred.ts'

const normPath = (p: string): string => {
  const r = resolve(p)
  return process.platform === 'win32' ? r.toLowerCase() : r
}

function isAllowedAuthHomeDir(raw: string, pool: HostServices['pool']): boolean {
  if (/[\r\n\0]/.test(raw)) return false
  const cmp = normPath(raw)
  if (cmp === normPath(homedir())) return true
  const accounts = typeof pool?.getAccounts === 'function' ? pool.getAccounts() : []
  if (accounts.some((acc) => acc.dir && cmp === normPath(acc.dir))) return true
  const baseDir = defaultPoolDir()
  if (!baseDir) return false
  const base = normPath(baseDir)
  return cmp === base || cmp.startsWith(base.endsWith(sep) ? base : base + sep)
}

function handleAuthBegin(services: HostServices, req: unknown, res: unknown): void {
  const { getConfig, auth, pool } = services
  postJson(req, res, async (body, raw) => {
    const homeDir = optStr(body, 'homeDir')
    if (homeDir !== undefined && !isAllowedAuthHomeDir(homeDir, pool)) {
      sendJson(raw, 400, { error: 'homeDir must belong to a managed account or user home' }); return
    }
    const bodyProxy = optStr(body, 'proxyUrl') ?? ''
    const proxyErr = validateProxyUrl(bodyProxy)
    if (proxyErr) { sendJson(raw, 400, { error: proxyErr }); return }
    const proxyUrl = bodyProxy || getConfig().proxyUrl.trim() || detectSystemProxy() || undefined
    sendJson(raw, 200, await auth.begin(homeDir, typeof body.accountId === 'string' ? body.accountId : undefined, proxyUrl))
  })
}

function handleAuthCode(services: HostServices, req: unknown, res: unknown): void {
  const { store, pool, quota, catalog, auth } = services
  postJson(req, res, async (body, raw) => {
    const code = strField(body, 'code')
    if (code === '') { sendJson(raw, 400, { error: 'missing code' }); return }
    const st = await auth.submitCode(code)
    if (st.phase === 'ok') {
      const acc = st.accountId ? pool.getAccount(st.accountId) : undefined
      if (st.accountId) { if (acc) void quota.refreshAccountQuota(acc).catch(() => undefined) }
      else void quota.refreshAllQuotas().catch(() => undefined)
      store.clear()
      void catalog.forceRefresh().catch(() => undefined)
    }
    sendJson(raw, 200, st)
  })
}

function handleAuthQr(services: HostServices, res: unknown): void {
  runRoute(res, async () => {
    const st = services.auth.status()
    const url = st.phase === 'pending' ? st.url : undefined
    const raw = res as RawRes
    if (!url) { raw.writeHead(404, { 'Content-Type': 'text/plain' }); raw.end('no pending auth'); return }
    try {
      const mod = (await import('qrcode')) as unknown as { toBuffer: (t: string, o?: { type?: string; width?: number; margin?: number }) => Promise<Buffer> }
      const png = await mod.toBuffer(url, { type: 'png', width: 220, margin: 1 })
      raw.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }); raw.end(png)
    } catch { sendJson(raw, 500, { error: 'qr generation failed' }) }
  })
}

export function register(reg: RouteRegistrar, services: HostServices): void {
  reg({ kind: 'exact', path: '/plugins/agy-link/auth', handler: (req, res) => handleAuthBegin(services, req, res) })
  reg({ kind: 'exact', path: '/plugins/agy-link/auth-code', handler: (req, res) => handleAuthCode(services, req, res) })
  reg({ kind: 'exact', path: '/plugins/agy-link/auth-cancel', handler: (req, res) => postJson(req, res, (_b, raw) => sendJson(raw, 200, services.auth.cancelAuth())) })
  reg({ kind: 'exact', path: '/plugins/agy-link/qr', handler: (_req, res) => handleAuthQr(services, res) })
}
