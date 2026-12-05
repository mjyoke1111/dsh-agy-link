import { isTerminalAuthError, type ManagedAccount } from '../../../common/pool-types.ts'
import { maskPoolProxyCredentials, maskProxyUrl, validateProxyUrl } from '../../../common/proxy-validate.ts'
import { normalizeModelFamily } from '../../../common/quota-bench.ts'
import { QUOTA_REFRESH_DEDUP_MS } from '../../../common/timeouts.ts'
import { agyMcpConfigPath, registerBridgeMcpConfig } from '../../../host/mcp-bridge.ts'
import { isolatedHomeEnv, openAccountTerminal } from '../../../host/runner.ts'
import type { HostServices } from '../../../host/services.ts'
import { detectSystemProxy } from '../../../host/wincred.ts'
import { optStr, postJson, sendJson, strField, type RawRes, type RouteRegistrar } from '../respond.ts'

const MAX_ALIAS_LEN = 64, WARMUP_DEDUP_MS = 180_000
const quotaRefreshInFlight = new Map<string, Promise<void>>(), warmupInFlight = new Map<string, Promise<void>>()
let catalogWarmInFlight: Promise<void> | null = null

const safePool = (pool: HostServices['pool'], fallbackProxy?: string) =>
  maskPoolProxyCredentials(fallbackProxy === undefined ? pool.getPoolData() : pool.getPoolData(fallbackProxy))
const safeAccount = (acc: ManagedAccount): ManagedAccount => acc.proxyUrl ? { ...acc, proxyUrl: maskProxyUrl(acc.proxyUrl) } : acc

function runDeduped(map: Map<string, Promise<void>>, key: string, ttlMs: number, work: () => Promise<void>): void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const entry = work().catch(() => undefined).finally(() => { if (timer !== undefined) clearTimeout(timer); if (map.get(key) === entry) map.delete(key) })
  map.set(key, entry)
  timer = setTimeout(() => { if (map.get(key) === entry) map.delete(key) }, ttlMs)
  timer.unref?.()
}

function triggerCatalogWarm(services: HostServices): void {
  if (catalogWarmInFlight !== null || typeof services.catalog.warmAccounts !== 'function') return
  const job = services.catalog.warmAccounts(services.pool.getAccounts()).catch(() => undefined).finally(() => { if (catalogWarmInFlight === job) catalogWarmInFlight = null })
  catalogWarmInFlight = job
}

function notifyAccountSwitch(services: HostServices, activeId: string | undefined, prevId: string | undefined): void {
  const { pool, catalog, notifyPicker } = services
  if (typeof pool.onAccountSwitch === 'function' && Boolean(activeId && activeId !== prevId)) return
  notifyPicker()
  if (!activeId) return
  if (typeof catalog.forceRefreshAndNotify === 'function') void catalog.forceRefreshAndNotify(activeId).catch(() => undefined)
  else if (typeof catalog.forceRefresh === 'function') void catalog.forceRefresh(activeId).catch(() => undefined)
}

function handleBeginAdd(services: HostServices, req: unknown, res: unknown): void {
  const { getConfig, pool, poolAuth } = services
  postJson(req, res, async (body, raw) => {
    const accountId = optStr(body, 'accountId'), cfgProxy = getConfig().proxyUrl.trim(), bodyProxy = optStr(body, 'proxyUrl') ?? ''
    const proxyErr = validateProxyUrl(bodyProxy)
    if (proxyErr) { sendJson(raw, 400, { ok: false, phase: 'failed', code: 'invalid_proxy', error: proxyErr }); return }
    if (accountId !== undefined) {
      const acc = pool.getAccount(accountId)
      if (!acc) { sendJson(raw, 404, { ok: false, phase: 'failed', code: 'request_failed', error: 'account not found' }); return }
      const resolvedBody = bodyProxy && acc.proxyUrl && bodyProxy === maskProxyUrl(acc.proxyUrl) ? acc.proxyUrl : bodyProxy
      const proxy = resolvedBody || acc.proxyUrl || cfgProxy || detectSystemProxy() || undefined
      const st = acc.systemHome || acc.id === 'acc_primary' ? await poolAuth.beginPrimary(proxy) : await poolAuth.beginAccount(acc.id, proxy)
      sendJson(raw, st.ok ? 200 : 500, st); return
    }
    const st = await poolAuth.begin(typeof body.alias === 'string' ? body.alias : undefined, bodyProxy || cfgProxy || detectSystemProxy() || undefined)
    sendJson(raw, st.ok ? 200 : 500, st)
  })
}

function handleRefreshQuota(services: HostServices, req: unknown, res: unknown): void {
  const { pool, quota, catalog } = services
  postJson(req, res, (body, raw) => {
    const id = strField(body, 'id'), key = id || '__all__', alreadyRunning = quotaRefreshInFlight.has(key)
    if (!alreadyRunning) {
      runDeduped(quotaRefreshInFlight, key, QUOTA_REFRESH_DEDUP_MS, async () => {
        if (id) {
          const acc = pool.getAccount(id); if (acc) await quota.refreshAccountQuota(acc, true)
          await catalog.forceRefresh(id).catch(() => undefined)
        } else {
          await quota.refreshAllQuotas(true); await catalog.forceRefresh().catch(() => undefined); triggerCatalogWarm(services)
        }
      })
    }
    sendJson(raw, 200, { ok: true, pending: true, alreadyRunning, pool: safePool(pool) })
  })
}

function handleWarmup(services: HostServices, req: unknown, res: unknown): void {
  const { pool, quota, warmup } = services
  postJson(req, res, (body, raw) => {
    const id = strField(body, 'id'), force = body.force === true, ignoreFailureBackoff = body.ignoreFailureBackoff === true, rawModel = body.model
    if (rawModel !== undefined && (typeof rawModel !== 'string' || !/^[A-Za-z0-9._/-]{1,80}$/.test(rawModel))) { sendJson(raw, 400, { error: 'invalid model' }); return }
    if (id === '' && body.all !== true) { sendJson(raw, 400, { error: 'id or { all: true } required' }); return }
    if (id && !pool.getAccount(id)) { sendJson(raw, 404, { error: 'Account not found' }); return }
    const model = typeof rawModel === 'string' ? rawModel : undefined, key = id || '__all__'
    const alreadyRunning = warmupInFlight.has(key) || (key === '__all__' ? warmupInFlight.size > 0 : warmupInFlight.has('__all__')) || (typeof warmup?.isRunning === 'function' && warmup.isRunning())
    if (!alreadyRunning) {
      runDeduped(warmupInFlight, key, WARMUP_DEDUP_MS, async () => {
        const opts = { force, ...(ignoreFailureBackoff ? { ignoreFailureBackoff: true } : {}) }
        if (id) {
          const acc = pool.getAccount(id); if (!acc) return
          const results = await warmup.warmupAccount(acc, { ...opts, ...(model !== undefined ? { model } : {}) })
          if (results.some((r) => r.success === true && !r.skipped)) await quota.refreshAccountQuota(acc, true).catch(() => undefined)
          return
        }
        const results = await warmup.warmupAllAccounts(opts)
        for (const accId of new Set(results.filter((r) => r.success === true && !r.skipped).map((r) => r.accountId))) {
          const acc = pool.getAccount(accId)
          if (acc && acc.enabled && !isTerminalAuthError(acc.authError)) await quota.refreshAccountQuota(acc, true).catch(() => undefined)
        }
      })
    }
    sendJson(raw, 200, { ok: true, pending: true, alreadyRunning, warmupState: typeof warmup?.status === 'function' ? warmup.status() : null, pool: safePool(pool) })
  }, { strict: true })
}

function handleImport(services: HostServices, req: unknown, res: unknown): void {
  const { getConfig, poolAuth, pool, notifyPicker } = services
  postJson(req, res, async (body, raw) => {
    const token = strField(body, 'token', true), alias = typeof body.alias === 'string' ? body.alias.trim() : undefined, bodyProxy = optStr(body, 'proxyUrl') ?? ''
    const proxyErr = validateProxyUrl(bodyProxy)
    if (proxyErr) { sendJson(raw, 400, { ok: false, error: proxyErr, code: 'invalid_proxy' }); return }
    if (!token) { sendJson(raw, 400, { ok: false, error: 'Token is required' }); return }
    const result = await poolAuth.importRefreshToken(token, alias, bodyProxy || getConfig().proxyUrl.trim() || detectSystemProxy() || undefined)
    if (result.ok) {
      notifyPicker()
      sendJson(raw, 200, { ok: true, account: result.account ? safeAccount(result.account) : result.account, isNew: result.isNew, email: result.email, pool: safePool(pool) })
    } else sendJson(raw, 400, { ok: false, error: result.error || 'Import failed', code: result.code })
  })
}

export function register(reg: RouteRegistrar, services: HostServices): void {
  const { getConfig, pool, poolAuth, store, bridgeState, notifyPicker } = services
  const post = (path: string, fn: (body: Record<string, unknown>, raw: RawRes) => Promise<void> | void) =>
    reg({ kind: 'exact', path, handler: (req, res) => postJson(req, res, fn) })

  reg({ kind: 'exact', path: '/plugins/agy-link/pool', handler: (_req, res) => sendJson(res as RawRes, 200, safePool(pool, getConfig().proxyUrl.trim() || undefined)) })
  reg({ kind: 'exact', path: '/plugins/agy-link/pool/begin-add', handler: (req, res) => handleBeginAdd(services, req, res) })
  post('/plugins/agy-link/pool/complete-add', async (body, raw) => {
    const code = strField(body, 'code')
    if (!code) { sendJson(raw, 400, { ok: false, phase: 'waiting', code: 'missing_code' }); return }
    const st = await poolAuth.submitCode(code)
    sendJson(raw, st.ok ? 200 : 400, { ok: st.ok, phase: st.phase, code: st.code, pool: safePool(pool) })
  })
  post('/plugins/agy-link/pool/cancel-add', async (_b, raw) => { await poolAuth.cancel(); sendJson(raw, 200, { ok: true, pool: safePool(pool) }) })
  reg({ kind: 'exact', path: '/plugins/agy-link/pool/import', handler: (req, res) => handleImport(services, req, res) })
  post('/plugins/agy-link/pool/add', (body, raw) => {
    const acc = pool.createAccountSlot(typeof body.alias === 'string' ? body.alias : undefined)
    const cfg = getConfig()
    if (bridgeState.bridge !== null && (cfg.mcpConfigScope === 'global' || cfg.mcpConfigScope === 'both')) {
      registerBridgeMcpConfig(bridgeState, agyMcpConfigPath('', isolatedHomeEnv(acc.dir)), cfg.mcpSchemaDoctor)
    }
    pool.markAuthRequired(acc.id, 'not signed in yet — complete the terminal login')
    if (body.autoOpenTerminal !== false && acc.dir) openAccountTerminal(acc.dir)
    sendJson(raw, 200, { ok: true, account: safeAccount(acc), pool: safePool(pool) })
  })
  post('/plugins/agy-link/pool/open-terminal', (body, raw) => {
    const acc = pool.getAccount(strField(body, 'id'))
    if (!acc || !acc.dir) { sendJson(raw, 400, { error: 'account has no isolated directory' }); return }
    openAccountTerminal(acc.dir); sendJson(raw, 200, { ok: true, dir: acc.dir })
  })
  post('/plugins/agy-link/pool/remove', (body, raw) => {
    if (pool.deleteAccount(strField(body, 'id'))) store?.cleanupStaleAccounts?.(new Set(pool.getAccounts().map((a) => a.id)))
    notifyPicker(); sendJson(raw, 200, { ok: true, pool: safePool(pool) })
  })
  post('/plugins/agy-link/pool/enable', (body, raw) => {
    const ok = pool.setAccountEnabled(strField(body, 'id'), typeof body.enabled === 'boolean' ? body.enabled : true)
    if (ok) notifyPicker()
    sendJson(raw, ok ? 200 : 400, { ok, pool: safePool(pool) })
  })
  post('/plugins/agy-link/pool/proxy', (body, raw) => {
    const id = strField(body, 'id'), rawProxy = typeof body.proxyUrl === 'string' ? body.proxyUrl : undefined
    const proxyErr = validateProxyUrl(rawProxy)
    if (proxyErr) { sendJson(raw, 400, { ok: false, error: proxyErr }); return }
    const existing = id && typeof pool.getAccount === 'function' ? pool.getAccount(id)?.proxyUrl : undefined
    pool.setAccountProxy(id, rawProxy !== undefined && existing && rawProxy.trim() === maskProxyUrl(existing) ? existing : rawProxy)
    sendJson(raw, 200, { ok: true, pool: safePool(pool) })
  })
  reg({ kind: 'exact', path: '/plugins/agy-link/pool/alias', handler: (req, res) => postJson(req, res, (body, raw) => {
    const id = strField(body, 'id', true), alias = strField(body, 'alias', true)
    if (id === '') { sendJson(raw, 400, { ok: false, error: 'id is required' }); return }
    if (alias === '') { sendJson(raw, 400, { ok: false, error: 'alias must not be empty' }); return }
    if (alias.length > MAX_ALIAS_LEN) { sendJson(raw, 400, { ok: false, error: `alias is too long (max ${MAX_ALIAS_LEN})` }); return }
    if (!pool.setAccountAlias(id, alias)) { sendJson(raw, 404, { ok: false, error: 'account not found' }); return }
    sendJson(raw, 200, { ok: true, pool: safePool(pool) })
  }) })
  post('/plugins/agy-link/pool/primary', (body, raw) => {
    const id = strField(body, 'id'), prev = pool.getPoolData().primaryAccountId
    if (pool.setPrimaryAccount(id)) notifyAccountSwitch(services, id, prev)
    sendJson(raw, 200, { ok: true, pool: safePool(pool) })
  })
  post('/plugins/agy-link/pool/mode', (_b, raw) => { pool.setMode('sequential'); sendJson(raw, 200, { ok: true, pool: safePool(pool) }) })
  reg({ kind: 'exact', path: '/plugins/agy-link/pool/refresh-quota', handler: (req, res) => handleRefreshQuota(services, req, res) })
  reg({ kind: 'exact', path: '/plugins/agy-link/pool/warmup', handler: (req, res) => handleWarmup(services, req, res) })
  post('/plugins/agy-link/pool/clear-cooldown', (body, raw) => {
    pool.clearCooldown(typeof body.id === 'string' ? body.id : undefined, typeof body.family === 'string' ? body.family as never : undefined, true)
    notifyPicker(); sendJson(raw, 200, { ok: true, pool: safePool(pool) })
  })
  post('/plugins/agy-link/pool/set-active', (body, raw) => {
    const id = strField(body, 'id'), rawFamily = typeof body.family === 'string' ? body.family : undefined
    const family = rawFamily ? normalizeModelFamily(rawFamily) : 'google'
    if (rawFamily && !family) { sendJson(raw, 400, { ok: false, error: 'invalid family', pool: safePool(pool) }); return }
    const target = family ?? 'google', prev = pool.getActiveAccountId(target), ok = id !== '' && pool.setActiveAccount(id, target)
    if (ok) notifyAccountSwitch(services, id, prev)
    sendJson(raw, ok ? 200 : 400, { ok, pool: safePool(pool) })
  })
  post('/plugins/agy-link/pool/reorder', (body, raw) => {
    const ids = Array.isArray(body.ids) ? (body.ids as unknown[]).filter((x): x is string => typeof x === 'string') : []
    const prev = pool.getActiveAccountId('google')
    if (pool.reorderAccounts(ids)) notifyAccountSwitch(services, pool.getActiveAccountId('google'), prev)
    sendJson(raw, 200, { ok: true, pool: safePool(pool) })
  })
}
