export const BRIDGED_SCOPE_MARKER = '|scope:'
export const BRIDGED_SESSION_MARKER = '|session:'
export const DEFAULT_ACP_IDLE_TTL_MS = 15 * 60_000

export interface PoolVictimCandidate { lastUsedAt: number; isBusy: boolean; hasActivePrompt?: () => boolean }

export function pickPoolCapacityVictim<T extends PoolVictimCandidate>(
  entries: Iterable<[string, T]>,
  opts: { maxProcesses: number; maxBridgedProcesses?: number; size: number; isRetained: (p: T) => boolean; isBusy?: (p: T) => boolean },
): string | null {
  let oldestFree: string | null = null, oldestFreeAt = Infinity
  let oldestAny: string | null = null, oldestAnyAt = Infinity
  let oldestScopedFree: string | null = null, oldestScopedFreeAt = Infinity
  for (const [k, p] of entries) {
    if (p.isBusy || p.hasActivePrompt?.() === true || opts.isBusy?.(p) === true) continue
    if (k.includes(BRIDGED_SCOPE_MARKER) || k.includes(BRIDGED_SESSION_MARKER)) {
      if (!opts.isRetained(p) && p.lastUsedAt < oldestScopedFreeAt) { oldestScopedFreeAt = p.lastUsedAt; oldestScopedFree = k }
      continue
    }
    if (p.lastUsedAt < oldestAnyAt) { oldestAnyAt = p.lastUsedAt; oldestAny = k }
    if (!opts.isRetained(p) && p.lastUsedAt < oldestFreeAt) { oldestFreeAt = p.lastUsedAt; oldestFree = k }
  }
  if (oldestFree !== null || oldestAny !== null) return oldestFree ?? oldestAny
  return opts.size >= (opts.maxBridgedProcesses ?? Math.max(4, opts.maxProcesses)) ? oldestScopedFree : null
}

export function effectiveAcpIdleTtlMs(explicitIdleTtlMs: number | undefined, agyIdleKillMs: number | undefined): number {
  if (explicitIdleTtlMs !== undefined) return explicitIdleTtlMs
  return agyIdleKillMs !== undefined && agyIdleKillMs > 0 && agyIdleKillMs < DEFAULT_ACP_IDLE_TTL_MS ? agyIdleKillMs : DEFAULT_ACP_IDLE_TTL_MS
}
