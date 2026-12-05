import type { HostServices } from './services.ts'
import { latestAgyModelOf } from './service-helpers.ts'
import { buildSessionView, type SessionView } from '../common/session-view.ts'
import { modelFamilyOf, sharedArgonPeerFamily, type ManagedAccount, type ModelFamily } from '../common/pool-types.ts'
import { stickyAccount } from '../provider/account-selection.ts'
import { resolveEligibleActiveAccountId } from '../domain/accounts/selection.ts'

export function resolveSessionModel(services: HostServices, sessionId: string): string {
  let model = ''
  if (sessionId) {
    try { model = (latestAgyModelOf(services.sessionsSvc()?.get(sessionId)) ?? '').trim() } catch { model = '' }
  }
  return model || (services.getConfig().defaultModel ?? '').trim() || (services.lastRun?.model ?? '').trim()
}

function liveSessionAccountId(services: HostServices, accounts: readonly ManagedAccount[], sessionId: string, family: ModelFamily): string | undefined {
  const raw = services.adapter?.activeAccountForSession?.(sessionId) ?? (() => {
    const r = services.adapter?.getActiveRun?.(sessionId)
    return r && !r.isSettled && r.accountId && r.family ? { accountId: r.accountId, family: r.family } : undefined
  })()
  if (!raw) return undefined
  const acc = accounts.find((a) => a.id === raw.accountId)
  return acc && (raw.family === family || sharedArgonPeerFamily(acc, family) === raw.family) ? acc.id : undefined
}

export function resolveSessionView(services: HostServices, sessionId: string): SessionView {
  const cfg = services.getConfig(), model = resolveSessionModel(services, sessionId), pool = services.pool
  let poolData = typeof pool?.getPoolData === 'function' ? pool.getPoolData(cfg.proxyUrl?.trim() || undefined) : undefined
  const accounts = typeof pool?.getAccounts === 'function' ? pool.getAccounts() : (poolData?.accounts ?? [])
  const fam: ModelFamily = model ? modelFamilyOf(model) : 'unknown'
  let stickyId: string | undefined
  if (fam !== 'unknown' && sessionId && pool) {
    stickyId = liveSessionAccountId(services, accounts, sessionId, fam)
    if (stickyId === undefined) {
      try { stickyId = stickyAccount({ pool, store: services.store }, fam, sessionId, model)?.id } catch { stickyId = undefined }
    }
  }
  if (poolData && fam !== 'unknown' && pool && poolData.resolvedActiveAccountIds?.[fam] !== undefined) {
    let predicted: string | undefined
    try { predicted = resolveEligibleActiveAccountId(accounts, poolData.activeAccountIds, fam, pool, Date.now(), model) } catch { predicted = undefined }
    const resolved = { ...(poolData.resolvedActiveAccountIds ?? {}) }
    if (predicted !== undefined) resolved[fam] = predicted; else delete resolved[fam]
    poolData = { ...poolData, resolvedActiveAccountIds: resolved }
  }
  return buildSessionView({ poolData, accounts, model, stickyAccountId: stickyId })
}
