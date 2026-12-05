import type { ManagedAccount } from '../common/pool-types.ts'
import { isProtectedNonConsumerCredential, isSlotAtLeastAsFresh, sameCredentialGrant } from '../domain/credentials/docs.ts'
import { installSlotTracked, isExternalSlotSignIn } from '../domain/credentials/external-guard.ts'
import type { CredentialPlatform } from '../domain/credentials/platform.ts'
import { defaultSlotIo, readPrimaryCredential, syncPrimaryDiskToken } from './credential-slot.ts'

export interface SyncPrimarySlotOpts { respectExternalSignIn?: boolean; log: (msg: string) => void }
export interface CliQuotaDeps { bin: () => string | null; viaCli: () => boolean; preemptAutoUpdate: () => boolean; syncSlot?: () => boolean; log: (msg: string) => void }
export type { ManagedAccount }

export function syncPrimarySlotFromStore(io: CredentialPlatform, poolDir: string, opts: SyncPrimarySlotOpts): boolean {
  const raw = readPrimaryCredential(poolDir)?.raw
  if (!raw) return false
  const diskOpts = { baseDir: poolDir, respectExternalSignIn: opts.respectExternalSignIn === true, log: opts.log }, live = io.readSlot()
  if (isProtectedNonConsumerCredential(live, raw)) { opts.log('[agy-link] quota token sync skipped: preserving non-consumer / GCP credential in Windows slot'); return false }
  if (isSlotAtLeastAsFresh(live, raw)) { syncPrimaryDiskToken(raw, diskOpts); return true }
  if (!sameCredentialGrant(live, raw) && opts.respectExternalSignIn === true && isExternalSlotSignIn(live, raw, poolDir)) {
    opts.log('[agy-link] quota token sync skipped: preserving external standalone AGY sign-in in Windows slot')
    return false
  }
  try { installSlotTracked(io, raw, poolDir, opts.log, 'quota token refresh'); syncPrimaryDiskToken(raw, diskOpts); return true }
  catch { return false }
}

export function buildCliQuotaDeps(opts: { bin: () => string | null; viaCli: () => boolean; preemptAutoUpdate: () => boolean; poolDir: () => string; respectExternalSignIn?: () => boolean; log: (msg: string) => void }): CliQuotaDeps {
  const base = { bin: opts.bin, viaCli: opts.viaCli, preemptAutoUpdate: opts.preemptAutoUpdate, log: opts.log }
  if (process.platform !== 'win32') return base
  return { ...base, syncSlot: () => syncPrimarySlotFromStore(defaultSlotIo(), opts.poolDir(), { respectExternalSignIn: opts.respectExternalSignIn?.() === true, log: opts.log }) }
}
