import { Err, isAccountScopedFailure } from '../common/types.ts'

export interface FailoverContext { enabledAccounts: () => number; sharesSingleEgress: () => boolean }

export class FailoverBudget {
  private static readonly FAILOVER_WINDOW_MS = 120_000
  private static readonly RATE_LIMIT_WINDOW_MS = 600_000
  private static readonly NETWORK_WINDOW_MS = 600_000

  private readonly failover = new Map<string, { count: number; firstAt: number }>()
  private readonly rateLimit = new Map<string, { count: number; firstAt: number }>()
  private readonly network = new Map<string, { count: number; at: number }>()

  private sweepIfLarge(now: number): void {
    if (this.failover.size > 256) for (const [k, v] of this.failover) if (now - v.firstAt > FailoverBudget.FAILOVER_WINDOW_MS) this.failover.delete(k)
    if (this.rateLimit.size > 256) for (const [k, v] of this.rateLimit) if (now - v.firstAt > FailoverBudget.RATE_LIMIT_WINDOW_MS) this.rateLimit.delete(k)
    if (this.network.size > 256) for (const [k, v] of this.network) if (now - v.at > FailoverBudget.NETWORK_WINDOW_MS) this.network.delete(k)
  }

  claim(sessionKey: string, code: string | undefined, ctx: FailoverContext): boolean {
    if (!isAccountScopedFailure(code)) return false
    if (code === Err.NETWORK && ctx.sharesSingleEgress()) return true
    const max = Math.max(1, ctx.enabledAccounts() - 1), now = Date.now()
    this.sweepIfLarge(now)
    const isRl = code === Err.RATE_LIMIT
    const map = isRl ? this.rateLimit : this.failover
    const win = isRl ? FailoverBudget.RATE_LIMIT_WINDOW_MS : FailoverBudget.FAILOVER_WINDOW_MS
    const prev = map.get(sessionKey)
    const fresh = prev === undefined || now - prev.firstAt > win
    const count = fresh ? 0 : prev.count
    if (count >= max) return false
    map.set(sessionKey, { count: count + 1, firstAt: fresh ? now : prev.firstAt })
    return true
  }

  dropBudget(sessionKey: string): void { this.failover.delete(sessionKey) }
  clearRateLimit(sessionKey: string): void { this.rateLimit.delete(sessionKey) }

  noteNetworkFailure(sessionKey: string): number {
    if (!sessionKey) return 1
    const now = Date.now(), prev = this.network.get(sessionKey)
    const count = (prev === undefined || now - prev.at > FailoverBudget.NETWORK_WINDOW_MS ? 0 : prev.count) + 1
    this.network.set(sessionKey, { count, at: now })
    return count
  }

  clearNetworkStreak(sessionKey: string): void { if (sessionKey) this.network.delete(sessionKey) }
}
