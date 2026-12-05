import { accountTokenFilePath, hashCredentialFingerprint, isProtectedNonConsumerCredential, parseCredentialDoc, readLastInstalledFingerprintAt, readPrimaryCredentialAt, readTokenFileRaw, sameCredentialGrant, type PrimaryCredential } from './docs.ts'
import { installSlotTracked, isExternalSlotSignIn } from './external-guard.ts'
import { acquireCrossProcessSlotLock } from './lock.ts'
import { credentialSlotMutex } from './mutex.ts'
import type { CredentialPlatform } from './platform.ts'
import { resolvePrimaryCredentialAt, type AccountPoolLike } from './resolve.ts'
import { fastPathRunCount, isSlotSwitchPending } from './switch-state.ts'

export interface AcquireInput {
  baseDir: string; homeDir: string; platform: CredentialPlatform; log: (msg: string) => void
  signal?: AbortSignal; dispatchTimeoutMs?: number; parallel?: boolean; proxyUrl?: string; force?: boolean; respectExternalSignIn?: boolean
}

let slotOverwriteDetected = 0
let lastSlotRecoveryAt: number | null = null
export const slotGuardStats = (): { overwriteDetected: number; lastRecoveryAt: number | null } => ({ overwriteDetected: slotOverwriteDetected, lastRecoveryAt: lastSlotRecoveryAt })
export const noteSlotOverwrite = (): void => { slotOverwriteDetected += 1 }

export function slotIdentity(io: CredentialPlatform): string | null {
  try { return parseCredentialDoc((io.readSlotFresh ?? io.readSlot)())?.email ?? null } catch { return null }
}

export function slotEmailMatches(io: CredentialPlatform, expected: string | undefined): boolean {
  const actual = slotIdentity(io), want = (expected ?? '').trim().toLowerCase()
  if (actual === null || !want || actual.toLowerCase() === want) return true
  noteSlotOverwrite()
  return false
}

export interface PrimaryRecoveryResult { restored: boolean; reason: 'restored' | 'already-primary' | 'external' | 'busy' | 'unverifiable' | 'failed' }

export function reinstallAccountCredentialAt(accountRaw: string, input: AcquireInput, label = 'primary'): boolean {
  const live = (input.platform.readSlotFresh ?? input.platform.readSlot)()
  if (isProtectedNonConsumerCredential(live, accountRaw)) {
    input.log('[agy-link] credential reinstall skipped: preserving non-consumer / GCP credential in Windows slot')
    return false
  }
  const primaryRaw = readPrimaryCredentialAt(input.baseDir)?.raw ?? accountRaw
  if (input.respectExternalSignIn === true && isExternalSlotSignIn(live, primaryRaw, input.baseDir)) {
    input.log('[agy-link] credential reinstall skipped: preserving external standalone AGY sign-in in Windows slot')
    return false
  }
  try { installSlotTracked(input.platform, accountRaw, input.baseDir, input.log, label); return true } catch { return false }
}

const credentialDocEmailMatches = (raw: string, email: string): boolean => {
  const actual = (parseCredentialDoc(raw)?.email ?? '').trim().toLowerCase()
  return actual === '' || actual === email
}

function isPluginInstalledSlotLeftover(live: string, pool: AccountPoolLike | undefined, baseDir: string, homeDir: string): boolean {
  const lastInstalled = readLastInstalledFingerprintAt(baseDir), liveHash = hashCredentialFingerprint(live)
  if (lastInstalled !== null && liveHash !== null && liveHash === lastInstalled) return true
  for (const acc of pool?.getAccounts() ?? []) {
    if (!acc.dir || acc.systemHome) continue
    const secRaw = readTokenFileRaw(accountTokenFilePath(acc, homeDir))
    if (secRaw !== null && sameCredentialGrant(live, secRaw)) return true
  }
  return false
}

export async function recoverPrimarySlotAt(pool: AccountPoolLike | undefined, input: AcquireInput): Promise<PrimaryRecoveryResult> {
  const io = input.platform
  if (io.platform !== 'win32') return { restored: false, reason: 'already-primary' }
  if (fastPathRunCount() > 0 || isSlotSwitchPending() || credentialSlotMutex.pending > 0) return { restored: false, reason: 'busy' }
  let releaseMutex: (() => void) | null = null
  try { releaseMutex = await credentialSlotMutex.acquire({ timeoutMs: 1_500 }) } catch { return { restored: false, reason: 'busy' } }
  let releaseFileLock: (() => void) | null = null
  try {
    if (fastPathRunCount() > 0 || isSlotSwitchPending()) return { restored: false, reason: 'busy' }
    let primary: PrimaryCredential | null = null
    try {
      primary = await resolvePrimaryCredentialAt(pool, {
        baseDir: input.baseDir, homeDir: input.homeDir, platform: io, log: input.log,
        ...(input.proxyUrl === undefined ? {} : { proxyUrl: input.proxyUrl }),
        ...(input.force === undefined ? {} : { force: input.force }),
      })
    } catch { primary = null }
    if (primary === null) return { restored: false, reason: 'unverifiable' }
    const want = (primary.email ?? '').trim().toLowerCase()
    if (want && !credentialDocEmailMatches(primary.raw, want)) {
      input.log(`[agy-link] primary slot recovery refused: stored primary claims ${primary.email} but its credential names another account`)
      return { restored: false, reason: 'unverifiable' }
    }
    try { releaseFileLock = await acquireCrossProcessSlotLock(input.baseDir, { timeoutMs: 2_000, holder: 'recover-primary', log: input.log }) } catch { return { restored: false, reason: 'busy' } }
    if (fastPathRunCount() > 0 || isSlotSwitchPending()) return { restored: false, reason: 'busy' }
    const live = (io.readSlotFresh ?? io.readSlot)()
    if (!live?.trim()) return { restored: false, reason: 'external' }
    if (isProtectedNonConsumerCredential(live, primary.raw)) { input.log('[agy-link] primary slot recovery skipped: preserving non-consumer / GCP credential in Windows slot'); return { restored: false, reason: 'external' } }
    if (sameCredentialGrant(live, primary.raw)) return { restored: false, reason: 'already-primary' }
    if (!isPluginInstalledSlotLeftover(live, pool, input.baseDir, input.homeDir)) { input.log('[agy-link] primary slot recovery skipped: preserving external standalone AGY sign-in in Windows slot'); return { restored: false, reason: 'external' } }
    try { installSlotTracked(io, primary.raw, input.baseDir, input.log, 'primary') } catch { return { restored: false, reason: 'failed' } }
    const landed = slotIdentity(io)
    if (want && landed !== null && landed.toLowerCase() !== want) { input.log(`[agy-link] primary slot recovery failed: slot reads back as ${landed}`); return { restored: false, reason: 'failed' } }
    lastSlotRecoveryAt = Date.now()
    input.log('[agy-link] primary credential re-asserted into the Windows credential slot after the last run')
    return { restored: true, reason: 'restored' }
  } finally {
    try { releaseFileLock?.() } catch {}
    releaseMutex()
  }
}
