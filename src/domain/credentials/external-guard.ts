import type { ManagedAccount } from '../../common/pool-types.ts'
import { accountTokenFilePath, credentialFingerprint, isExternalCredentialGrant, isProtectedNonConsumerCredential, readLastInstalledFingerprintAt, readTokenFileRaw, sameCredentialGrant, writeLastInstalledFingerprintAt } from './docs.ts'
import { SlotUnavailableError } from './errors.ts'
import { installSlotBestEffort, installSlotOrThrow } from './lease.ts'
import type { CredentialPlatform } from './platform.ts'

const NON_CONSUMER_ERR = 'Windows Credential Manager holds a non-consumer / GCP Pay-as-you-go Antigravity sign-in. Refusing to overwrite it with a consumer credential so Antigravity Desktop stays on GCP.'

export const isExternalSlotSignIn = (liveSlotRaw: string | null | undefined, primaryRaw: string, baseDir: string): boolean =>
  isExternalCredentialGrant(liveSlotRaw, primaryRaw, baseDir)

export function installSlotTracked(io: CredentialPlatform, raw: string, baseDir: string, log: (msg: string) => void, label: string): void {
  installSlotOrThrow(io, raw, log, label)
  writeLastInstalledFingerprintAt(raw, baseDir)
}

export function restorePrimarySlotRespectingExternal(opts: { io: CredentialPlatform; primaryRaw: string; baseDir: string; log: (msg: string) => void; respectExternalSignIn: boolean; contextLabel: string }): boolean {
  const { io, primaryRaw, baseDir, log, respectExternalSignIn, contextLabel } = opts
  const live = (io.readSlotFresh ?? io.readSlot)()
  if (isProtectedNonConsumerCredential(live, primaryRaw)) {
    log(`[agy-link] non-consumer / GCP Antigravity sign-in detected (${contextLabel}) — preserving credential in Windows slot`)
    return false
  }
  if (sameCredentialGrant(live, primaryRaw)) return true
  if (isExternalSlotSignIn(live, primaryRaw, baseDir)) {
    if (respectExternalSignIn) {
      log(`[agy-link] external standalone AGY sign-in detected (${contextLabel}) — preserving external credential in Windows slot`)
      return false
    }
    log(`[agy-link] notice: external standalone AGY sign-in detected (${contextLabel}); enable respectExternalSignIn to preserve it`)
  }
  installSlotBestEffort(io, primaryRaw, log, 'primary')
  writeLastInstalledFingerprintAt(primaryRaw, baseDir)
  return true
}

export function assertPrimarySlotSafeToReassert(opts: { liveSlotRaw: string | null | undefined; primaryRaw: string; baseDir: string; log: (msg: string) => void; respectExternalSignIn: boolean; actionLabel?: string }): void {
  const { liveSlotRaw, primaryRaw, baseDir, log, respectExternalSignIn, actionLabel } = opts
  if (isProtectedNonConsumerCredential(liveSlotRaw, primaryRaw)) throw new SlotUnavailableError(NON_CONSUMER_ERR, 'primary')
  if (!isExternalSlotSignIn(liveSlotRaw, primaryRaw, baseDir)) return
  if (respectExternalSignIn) {
    throw new SlotUnavailableError('Windows Credential Manager holds a newer standalone AGY sign-in that differs from the saved primary credential. Re-authenticate primary via `/agy auth` or disable `respectExternalSignIn` to allow overwriting it.', 'primary')
  }
  log(`[agy-link] notice: Windows credential slot holds an unrecognised external sign-in; ${actionLabel ?? 're-asserting saved primary'} (set respectExternalSignIn: true to preserve external sign-ins)`)
}

export function assertDismissedPrimarySlotSafe(opts: { liveSlotRaw: string | null | undefined; accountRaw: string; baseDir: string; homeDir: string; accounts: readonly ManagedAccount[]; respectExternalSignIn: boolean }): void {
  const { liveSlotRaw, accountRaw, baseDir, homeDir, accounts, respectExternalSignIn } = opts
  if (isProtectedNonConsumerCredential(liveSlotRaw, accountRaw)) throw new SlotUnavailableError(NON_CONSUMER_ERR, 'primary')
  if (!respectExternalSignIn) return
  const liveFp = credentialFingerprint(liveSlotRaw)
  if (!liveFp) return
  const lastInstalled = readLastInstalledFingerprintAt(baseDir)
  if (lastInstalled && liveFp === lastInstalled) return
  const poolOwnsLive = accounts.some((acc) => {
    if (!acc.dir) return false
    const fp = credentialFingerprint(readTokenFileRaw(accountTokenFilePath(acc, homeDir)))
    return fp !== null && fp === liveFp
  })
  if (!poolOwnsLive) {
    throw new SlotUnavailableError('Windows Credential Manager holds an external standalone AGY sign-in while no primary account is in the pool. Disable `respectExternalSignIn` or add the primary account to allow overwriting it.', 'primary')
  }
}

export function validateSecondaryCredential(label: string, primaryRaw: string | null | undefined, accountRaw: string | null): { accountRaw: string; fingerprint: string } {
  if (!accountRaw) throw new SlotUnavailableError(`Account ${label} has no stored credential. Sign it in again before using it.`)
  const fingerprint = credentialFingerprint(accountRaw)
  if (!fingerprint) throw new SlotUnavailableError(`Account ${label} has an unreadable credential file. Sign it in again.`)
  if (primaryRaw && sameCredentialGrant(accountRaw, primaryRaw)) {
    throw new SlotUnavailableError(`Account ${label} holds the SAME credential as the primary account — its login was overwritten. Sign this account in again to restore its own token.`)
  }
  return { accountRaw, fingerprint }
}
