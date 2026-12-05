// Short-TTL (and optional stat-watched) cache for resolveConfig().
import { statSafe } from '../common/fast-io.ts'

export const CONFIG_CACHE_TTL_MS = 2_000

export interface CachedConfigGetter<T> {
  (): T
  invalidate(): void
  resolutions(): number
}

export function createCachedConfigResolver<T>(
  resolve: () => T,
  opts: { ttlMs?: number; now?: () => number; watchFile?: () => string } = {},
): CachedConfigGetter<T> {
  const ttlMs = opts.ttlMs ?? CONFIG_CACHE_TTL_MS
  const now = opts.now ?? (() => Date.now())
  let cached: T | undefined, cachedAt = Number.NEGATIVE_INFINITY, resolutions = 0, lastStamp = ''
  const getConfig = (): T => {
    const t = now()
    let stamp = ''
    if (opts.watchFile) {
      const st = statSafe(opts.watchFile())
      stamp = st ? `${st.mtimeMs}:${st.size}` : ''
    }
    if (cached === undefined || t - cachedAt >= ttlMs || (opts.watchFile && stamp !== lastStamp)) {
      cached = resolve()
      cachedAt = now()
      lastStamp = stamp
      resolutions++
    }
    return cached
  }
  return Object.assign(getConfig, {
    invalidate: (): void => { cached = undefined; cachedAt = Number.NEGATIVE_INFINITY; lastStamp = '' },
    resolutions: (): number => resolutions,
  })
}
