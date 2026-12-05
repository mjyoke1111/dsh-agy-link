const MAX_TRACKED_KEYS = 256

function setBounded(map: Map<string, number>, key: string, value: number): void {
  if (map.size >= MAX_TRACKED_KEYS && !map.has(key)) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(key, value)
}

export class SpawnLimiter {
  private readonly rateSlots: number[] = []
  private readonly nextAccountAt = new Map<string, number>()
  private readonly nextEgressAt = new Map<string, number>()

  reserveRateLimitSlot(limitPerMinute: number, now = Date.now()): { delayMs: number; slotAt: number } {
    if (limitPerMinute <= 0) return { delayMs: 0, slotAt: now }
    const cutoff = now - 60_000
    while (this.rateSlots.length > 0 && this.rateSlots[0]! <= cutoff) this.rateSlots.shift()
    const slotAt = this.rateSlots.length >= limitPerMinute
      ? Math.max(now, this.rateSlots[this.rateSlots.length - limitPerMinute]! + 60_000) : now
    this.rateSlots.push(slotAt)
    return { delayMs: Math.max(0, slotAt - now), slotAt }
  }

  cancelRateLimitSlot(slotAt: number): void {
    const idx = this.rateSlots.indexOf(slotAt)
    if (idx !== -1) this.rateSlots.splice(idx, 1)
  }

  reserveSpawnDelay(
    accountId: string | undefined, egressKey: string | undefined,
    minAccountIntervalMs = 500, jitterMs = Math.floor(Math.random() * 300), now = Date.now(),
  ): number {
    if ((!accountId && !egressKey) || (minAccountIntervalMs <= 0 && jitterMs <= 0)) return 0
    const slotAt = Math.max(now, accountId ? (this.nextAccountAt.get(accountId) ?? 0) : 0, egressKey ? (this.nextEgressAt.get(egressKey) ?? 0) : 0)
    if (accountId) setBounded(this.nextAccountAt, accountId, slotAt + Math.max(0, minAccountIntervalMs + jitterMs))
    if (egressKey) setBounded(this.nextEgressAt, egressKey, slotAt + Math.max(350, Math.floor(minAccountIntervalMs * 0.75)) + Math.floor(jitterMs * 0.5))
    return Math.max(0, slotAt - now)
  }
}
