export const QUOTA_ACCOUNT_REFRESH_MIN_GAP_MS = 5 * 60_000
const DEFAULT_BUSY_DEFER_MS = 5_000
const DEFAULT_MAX_BUSY_DEFERS = 24

export interface AccountQuotaRefresherOptions {
  isBusy?: () => boolean
  deferMs?: number
  maxDefers?: number
}

export class AccountQuotaRefresher {
  private readonly lastAttemptAt = new Map<string, number>()
  private readonly pendingTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private disposed = false

  constructor(
    private readonly refresh: (accountId: string) => Promise<void>,
    private readonly now: () => number = Date.now,
    private readonly minGapMs: number = QUOTA_ACCOUNT_REFRESH_MIN_GAP_MS,
    private readonly opts: AccountQuotaRefresherOptions = {},
  ) {}

  canRefresh(accountId: string): boolean {
    const last = this.lastAttemptAt.get(accountId)
    return last === undefined || this.now() - last >= this.minGapMs
  }

  private startRefresh(accountId: string): void {
    this.lastAttemptAt.set(accountId, this.now())
    void this.refresh(accountId).catch(() => undefined)
  }

  private scheduleDeferred(accountId: string, attempt: number): void {
    const timer = setTimeout(() => {
      this.pendingTimers.delete(accountId)
      if (this.disposed || !this.canRefresh(accountId)) return
      if (this.opts.isBusy?.()) {
        if (attempt + 1 < (this.opts.maxDefers ?? DEFAULT_MAX_BUSY_DEFERS)) this.scheduleDeferred(accountId, attempt + 1)
        return
      }
      this.startRefresh(accountId)
    }, this.opts.deferMs ?? DEFAULT_BUSY_DEFER_MS)
    timer.unref?.()
    this.pendingTimers.set(accountId, timer)
  }

  trigger(accountId: string): boolean {
    if (this.disposed || !this.canRefresh(accountId) || this.pendingTimers.has(accountId)) return false
    if (this.opts.isBusy?.()) { this.scheduleDeferred(accountId, 0); return true }
    this.startRefresh(accountId)
    return true
  }

  dispose(): void {
    this.disposed = true
    for (const t of this.pendingTimers.values()) clearTimeout(t)
    this.pendingTimers.clear()
  }

  async refreshIfStale(accountId: string, updatedAt: number | undefined, maxAgeMs: number): Promise<boolean> {
    if ((updatedAt === undefined ? Infinity : this.now() - updatedAt) <= maxAgeMs || !this.canRefresh(accountId)) return false
    this.lastAttemptAt.set(accountId, this.now())
    try { await this.refresh(accountId) } catch {}
    return true
  }
}
