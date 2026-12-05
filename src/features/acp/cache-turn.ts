import type { RawUsage } from '../../common/types.ts'
import { cacheMetrics } from '../../host/cache-metrics.ts'
import type { AttemptDeps, AttemptInput } from '../../provider/attempt.ts'
import { classifyCacheReason, formatCacheTurn, summarizeCacheTurn } from './cache-stats.ts'

export function reportAcpCacheTurn(args: {
  deps: AttemptDeps; input: AttemptInput
  sessionStatus: 'created' | 'resumed' | 'loaded' | 'cached' | 'rebuilt'
  lastUsage: RawUsage | null; envelopeUsage: RawUsage | undefined; selfHealed: boolean
}): void {
  const { deps, input, sessionStatus, lastUsage, envelopeUsage, selfHealed } = args
  const stats = summarizeCacheTurn(lastUsage ?? envelopeUsage)
  const modelSwitched = input.binding?.model !== undefined && input.model !== '' && input.binding.model !== input.model
  const accountSwitched = input.binding === undefined && input.sessionKey !== '' &&
    Object.keys(deps.store.all()).some((k) => k.startsWith(input.sessionKey + ':') && k !== input.sessionAccountKey)
  const idleMs = input.binding !== undefined ? Date.now() - input.binding.updatedAt : undefined
  const reason = classifyCacheReason({ sessionStatus, accountSwitched, modelSwitched, retried: selfHealed, ...(idleMs === undefined ? {} : { idleMs }) })
  cacheMetrics.record({ at: Date.now(), reason, stats, sessionKey: input.sessionKey, model: input.model })
  deps.log?.('[cache] ' + formatCacheTurn(stats, reason))
}
