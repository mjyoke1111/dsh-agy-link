import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tryWriteFileAtomic } from '../../common/atomic-write.ts'
import { statSafe } from '../../common/fast-io.ts'
import { mergeOrchestratorIntoAgySettings, type OrchestratorSettingsPayload } from '../../common/orchestrator.ts'

export type SettingsSyncResult = 'written' | 'unchanged' | 'skipped'
export const agySettingsFilePath = (home: string): string => join(home, '.gemini', 'antigravity-cli', 'settings.json')

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const writeMerged = (file: string, base: string | undefined, payload: OrchestratorSettingsPayload | undefined): SettingsSyncResult => {
  const merged = mergeOrchestratorIntoAgySettings(base, payload)
  if (merged === undefined || merged.trim() === '') return 'skipped'
  return tryWriteFileAtomic(file, merged.endsWith('\n') ? merged : merged + '\n') ? 'written' : 'skipped'
}

function clearOrUpdateSeats(file: string, base: string | undefined, payload: OrchestratorSettingsPayload | undefined): SettingsSyncResult {
  const hasSeats = Boolean(payload && (payload.planner !== undefined || payload.executor !== undefined))
  if (base === undefined || base.trim() === '') return hasSeats ? writeMerged(file, base, payload) : 'unchanged'
  let parsed: unknown
  try { parsed = JSON.parse(base.trim()) } catch { return 'skipped' }
  if (!isPlainObject(parsed)) return 'skipped'
  const existing = isPlainObject(parsed.orchestrator) ? parsed.orchestrator : null
  if (existing?.planner === payload?.planner && existing?.executor === payload?.executor) return 'unchanged'
  const nextOrch: Record<string, unknown> = existing ? { ...existing } : {}
  if (payload?.planner === undefined) delete nextOrch.planner; else nextOrch.planner = payload.planner
  if (payload?.executor === undefined) delete nextOrch.executor; else nextOrch.executor = payload.executor
  const nextDoc: Record<string, unknown> = { ...parsed }
  if (Object.keys(nextOrch).length === 0) delete nextDoc.orchestrator; else nextDoc.orchestrator = nextOrch
  return tryWriteFileAtomic(file, JSON.stringify(nextDoc, null, 2) + '\n') ? 'written' : 'skipped'
}

export function syncOrchestratorSettingsFileAt(
  file: string,
  payload: OrchestratorSettingsPayload | undefined,
  opts: { clearRemovedSeats?: boolean } = {},
): SettingsSyncResult {
  const hasSeats = Boolean(payload && (payload.planner !== undefined || payload.executor !== undefined))
  if (!hasSeats && !opts.clearRemovedSeats) return 'skipped'
  let base: string | undefined
  if (statSafe(file) !== null) {
    try { base = readFileSync(file, 'utf8') } catch { return 'skipped' }
  }
  if (opts.clearRemovedSeats) return clearOrUpdateSeats(file, base, payload)
  let existing: Record<string, unknown> | null = null
  if (base !== undefined && base.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(base.trim())
      if (!isPlainObject(parsed)) return 'skipped'
      existing = isPlainObject(parsed.orchestrator) ? parsed.orchestrator : null
    } catch { return 'skipped' }
  }
  if (existing !== null && (payload!.planner === undefined || existing.planner === payload!.planner) && (payload!.executor === undefined || existing.executor === payload!.executor)) {
    return 'unchanged'
  }
  return writeMerged(file, base, payload)
}
