import { AUTH_CONFIRM_STRIKES, isTerminalAuthError, isValidationRequiredAuthError, type AccountPoolData, type ManagedAccount, type ModelFamily } from '../../common/pool-types.ts'

export interface AuthFlagDeps { getData(): AccountPoolData; persist(): void; authStrikes: Map<string, number> }

export class AccountAuthFlags {
  constructor(private readonly deps: AuthFlagDeps) {}
  private account(id: string): ManagedAccount | undefined { return this.deps.getData().accounts.find((a) => a.id === id) }

  mark(id: string, reason?: string): void {
    const data = this.deps.getData(), acc = this.account(id)
    if (!acc) return
    acc.authRequired = true; acc.authMarkedAt = Date.now()
    acc.authError = reason || 'Authentication expired or revoked (invalid_grant)'
    if (data.lastActiveAccountId === id) data.lastActiveAccountId = undefined
    if (data.activeAccountIds) for (const [fam, accId] of Object.entries(data.activeAccountIds)) if (accId === id) delete data.activeAccountIds[fam as ModelFamily]
    this.deps.authStrikes.delete(id)
    this.deps.persist()
  }

  noteFailure(id: string, reason?: string): boolean {
    const strikes = (this.deps.authStrikes.get(id) ?? 0) + 1
    if (strikes < AUTH_CONFIRM_STRIKES) { this.deps.authStrikes.set(id, strikes); return false }
    this.mark(id, reason)
    return true
  }

  clear(id: string, force = false): void {
    const acc = this.account(id)
    if (!acc) return
    const unavail = acc.quotaUnavailable?.reason
    if (!force && (isTerminalAuthError(acc.authError) || isValidationRequiredAuthError(acc.authError) || unavail === 'tos_violation' || unavail === 'validation_required')) return
    delete acc.authRequired; delete acc.authError; delete acc.authMarkedAt; delete acc.authReverifyAttempts
    this.deps.authStrikes.delete(id)
    this.deps.persist()
  }

  noteReverifyAttempt(id: string): void {
    const acc = this.account(id)
    if (!acc?.authRequired) return
    acc.authReverifyAttempts = (acc.authReverifyAttempts ?? 0) + 1
    this.deps.persist()
  }

  healFromQuota(): string[] {
    const healed: string[] = []
    for (const acc of this.deps.getData().accounts) {
      if (!acc.authRequired || isTerminalAuthError(acc.authError)) continue
      const reason = acc.quotaUnavailable?.reason
      if (reason === 'validation_required' || reason === 'tos_violation') continue
      const markedAt = typeof acc.authMarkedAt === 'number' ? acc.authMarkedAt : 0
      let newest = 0
      for (const q of Object.values(acc.quotas ?? {})) if ((q?.updatedAt ?? 0) > newest) newest = q!.updatedAt!
      if (newest <= markedAt) continue
      delete acc.authRequired; delete acc.authError; delete acc.authMarkedAt; delete acc.authReverifyAttempts
      this.deps.authStrikes.delete(acc.id); healed.push(acc.id)
    }
    if (healed.length) this.deps.persist()
    return healed
  }
}
