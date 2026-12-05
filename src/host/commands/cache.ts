import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { cacheMetrics, formatCacheReport } from '../cache-metrics.ts'
import { ok } from './shared.ts'

export const handleCacheStats = async (): Promise<CommandResult> => ok(formatCacheReport(cacheMetrics.snapshot()).join('\n'))
