import { EventEmitter } from 'node:events'

let primaryFastRuns = 0
export const slotEvents = new EventEmitter()
slotEvents.setMaxListeners(500)

export interface InstalledIdentity { fingerprint: string; holders: number; finish: () => void }
let installedIdentity: InstalledIdentity | null = null
const pendingSwitchTargets = new Map<string, number>()

export const claimSwitchTarget = (key: string): void => { pendingSwitchTargets.set(key, (pendingSwitchTargets.get(key) ?? 0) + 1) }
export const releaseSwitchTarget = (key: string): void => {
  const left = (pendingSwitchTargets.get(key) ?? 0) - 1
  if (left > 0) pendingSwitchTargets.set(key, left)
  else pendingSwitchTargets.delete(key)
}
export const fastPathRunCount = (): number => primaryFastRuns + (installedIdentity?.holders ?? 0)
export const pendingSwitchKeys = (): string[] => [...pendingSwitchTargets.keys()]
export const isSlotSwitchPending = (): boolean => pendingSwitchTargets.size > 0
export const enterPrimaryFastRun = (): void => { primaryFastRuns += 1 }
export const primaryFastRunCount = (): number => primaryFastRuns
export const leavePrimaryFastRun = (): void => { if (primaryFastRuns > 0) primaryFastRuns -= 1 }
export const currentInstalledIdentity = (): InstalledIdentity | null => installedIdentity
export const setInstalledIdentity = (state: InstalledIdentity | null): void => { installedIdentity = state }
export const holdInstalledIdentity = (state: InstalledIdentity): void => { state.holders += 1 }
