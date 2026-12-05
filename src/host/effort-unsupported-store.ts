// Persisted list of models that reject `--effort`, stat-cached via fast-io for live reload.
import { join } from 'node:path'
import { writeFileAtomicSync } from '../common/atomic-write.ts'
import { clearFastIoCaches, readJsonCached } from '../common/fast-io.ts'

export interface EffortUnsupportedStore { read(): readonly string[]; remember(model: string): void }
export interface EffortUnsupportedStoreDeps { stateDir: () => string; notifyPicker: () => void; log?: (msg: string) => void }

export function createEffortUnsupportedStore(deps: EffortUnsupportedStoreDeps): EffortUnsupportedStore {
  const filePath = (): string => join(deps.stateDir(), 'effort-unsupported.json')
  const read = (): readonly string[] => {
    const raw = readJsonCached<unknown>(filePath(), [])
    return Array.isArray(raw) ? raw.filter((m): m is string => typeof m === 'string' && m.trim() !== '') : []
  }
  const remember = (model: string): void => {
    const known = read()
    const target = model.trim().toLowerCase()
    if (known.some((m) => m.trim().toLowerCase() === target)) return
    try {
      writeFileAtomicSync(filePath(), JSON.stringify([...known, model], null, 2))
      clearFastIoCaches()
    } catch (e) { deps.log?.('failed to persist the effort-unsupported list: ' + String(e)) }
    deps.notifyPicker()
  }
  return { read, remember }
}
