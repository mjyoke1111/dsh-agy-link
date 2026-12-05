import { cleanAgyConversations, compactAgyConversations, listAgyConversations, type ConversationsRunnerDeps } from '../../../features/conversations/service.ts'
import type { HostServices } from '../../../host/services.ts'
import { optStr, postJson, queryParam, requireMethod, runRoute, sendJson, type RawRes, type RouteRegistrar } from '../respond.ts'

function runnerDeps(services: HostServices): ConversationsRunnerDeps {
  return {
    bin: () => services.bin(),
    cfg: () => services.getConfig(),
    resolveAccount: (accountId) => {
      const id = accountId?.trim() || services.pool.getActiveAccountId?.('google')
      return id ? services.pool.getAccount(id) : undefined
    },
  }
}

function parseIds(raw: unknown): string[] | undefined {
  return Array.isArray(raw) && raw.every((x) => typeof x === 'string') ? (raw as string[]) : undefined
}

function handleMutate(
  services: HostServices,
  req: unknown,
  res: unknown,
  run: (deps: ConversationsRunnerDeps, body: Record<string, unknown>, ids?: string[], accountId?: string) => Promise<{ ok: boolean }>,
): void {
  postJson(req, res, async (body, raw) => {
    const ids = body.ids !== undefined ? parseIds(body.ids) : undefined
    if (body.ids !== undefined && ids === undefined) {
      sendJson(raw, 400, { ok: false, error: 'ids must be an array of conversation id strings' }); return
    }
    const result = await run(runnerDeps(services), body, ids, optStr(body, 'accountId'))
    sendJson(raw, result.ok ? 200 : 400, result)
  })
}

export function register(reg: RouteRegistrar, services: HostServices): void {
  reg({ kind: 'exact', path: '/plugins/agy-link/conversations/list', handler: (req, res) => runRoute(res, async () => {
    if (requireMethod(req, res, 'GET')) return
    const rawLimit = queryParam(req, 'limit')
    const accountId = queryParam(req, 'accountId') || undefined
    const result = await listAgyConversations(runnerDeps(services), {
      limit: rawLimit !== '' && /^\d+$/.test(rawLimit) ? Number(rawLimit) : 50,
      sort: queryParam(req, 'sort') === 'age' ? 'age' : 'size',
      ...(accountId ? { accountId } : {}),
    })
    sendJson(res as RawRes, result.ok ? 200 : 502, result)
  }) })
  reg({ kind: 'exact', path: '/plugins/agy-link/conversations/clean', handler: (req, res) => handleMutate(services, req, res, (deps, body, ids, accountId) =>
    cleanAgyConversations(deps, {
      dryRun: body.dryRun !== false,
      ...(typeof body.keepRecent === 'number' ? { keepRecent: body.keepRecent } : {}),
      ...(typeof body.minSize === 'string' ? { minSize: body.minSize } : {}),
      ...(typeof body.olderThan === 'string' ? { olderThan: body.olderThan } : {}),
      ...(ids ? { ids } : {}), ...(accountId ? { accountId } : {}),
    })) })
  reg({ kind: 'exact', path: '/plugins/agy-link/conversations/compact', handler: (req, res) => handleMutate(services, req, res, (deps, body, ids, accountId) =>
    compactAgyConversations(deps, {
      dryRun: body.dryRun === true, undo: body.undo === true, deleteBackups: body.deleteBackups === true,
      ...(ids ? { ids } : {}), ...(accountId ? { accountId } : {}),
    })) })
}
