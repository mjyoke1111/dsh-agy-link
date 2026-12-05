import type { ManagedAccount } from '../../common/pool-types.ts'
import { looksLikeAuthFailure } from '../../common/types.ts'
import type { AttemptDeps } from '../../provider/attempt.ts'

const ACP_AUTH_ERROR_RE = /\bauth_required\b|authentication required|invalid_grant|not logged into antigravity|silent sign-in failed/i

export function isAcpPreStreamAuthError(message: string): boolean {
  return looksLikeAuthFailure(message) || ACP_AUTH_ERROR_RE.test(message)
}

export async function healAcpAuthOnce(opts: { deps: AttemptDeps; account: ManagedAccount; usesSharedSlot: boolean }): Promise<boolean> {
  const { deps, account, usesSharedSlot } = opts
  const refreshed = deps.ensureFreshToken ? await deps.ensureFreshToken(account).catch(() => false) : false
  if (process.platform === 'win32' && deps.reinstallCredentialSlot && (usesSharedSlot || account.systemHome || !account.dir)) {
    const reinstalled = deps.reinstallCredentialSlot(account)
    return refreshed || reinstalled
  }
  return refreshed
}
