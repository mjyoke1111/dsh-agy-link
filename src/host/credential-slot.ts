// Windows credential-slot handoff host façade (state machine lives in src/domain/credentials/).
import type { ManagedAccount } from '../common/pool-types.ts'
import { accountTokenFilePath, ensureIsolatedDiskTokenClean, parseCredentialDoc, readPrimaryCredentialAt, syncPrimaryDiskTokenFile, writePrimaryCredentialAt, type PrimaryCredential } from '../domain/credentials/docs.ts'
import { recoverPrimarySlotAt, reinstallAccountCredentialAt, type PrimaryRecoveryResult } from '../domain/credentials/guards.ts'
import type { SlotLease } from '../domain/credentials/lease.ts'
import type { SlotIo } from '../domain/credentials/platform.ts'
import { resolvePrimaryCredentialAt } from '../domain/credentials/resolve.ts'
import { acquireCredentialSlotAt } from '../domain/credentials/slot.ts'
import { fetchUserEmail, refreshTokens } from './oauth.ts'
import { defaultPoolDir, type AccountPoolManager } from './pool.ts'
import { readWindowsCredentialRaw, writeWindowsCredentialRaw } from './wincred.ts'

const SLOT_TARGET = 'gemini:antigravity', noop = (): void => {}

export interface ResolveOptions {
  baseDir?: string; homeDir?: string; proxyUrl?: string; log?: (message: string) => void; io?: Partial<SlotIo>
  signal?: AbortSignal; dispatchTimeoutMs?: number; parallel?: boolean; force?: boolean; respectExternalSignIn?: boolean; syncPrimaryDisk?: boolean
}

export const defaultSlotIo = (): SlotIo => ({
  platform: process.platform,
  readSlot: () => readWindowsCredentialRaw(SLOT_TARGET),
  readSlotFresh: () => readWindowsCredentialRaw(SLOT_TARGET, 0),
  writeSlot: (raw) => writeWindowsCredentialRaw(raw, SLOT_TARGET),
  identify: identifyCredential,
})

export async function identifyCredential(raw: string | null | undefined, proxyUrl?: string): Promise<string | undefined> {
  const doc = parseCredentialDoc(raw)
  if (!doc) return undefined
  if (doc.accessToken && (!doc.expiryMs || doc.expiryMs > Date.now() + 60_000)) {
    const email = await fetchUserEmail(doc.accessToken, proxyUrl)
    if (email) return email
  }
  if (doc.refreshToken) {
    try { const r = await refreshTokens(doc.refreshToken, proxyUrl); if (r?.access_token) return await fetchUserEmail(r.access_token, proxyUrl) }
    catch { return undefined }
  }
  return undefined
}

function resolveIo(options: ResolveOptions): SlotIo {
  const base = defaultSlotIo(), ov = options.io
  return ov ? {
    platform: ov.platform ?? base.platform, readSlot: ov.readSlot ?? base.readSlot,
    readSlotFresh: ov.readSlotFresh ?? (ov.readSlot ?? base.readSlotFresh),
    writeSlot: ov.writeSlot ?? base.writeSlot, identify: ov.identify ?? base.identify,
  } : base
}

const buildCtx = (options: ResolveOptions, platform: SlotIo) => ({
  baseDir: options.baseDir ?? defaultPoolDir(),
  homeDir: options.homeDir ?? process.env.HOME ?? process.env.USERPROFILE ?? '',
  platform, log: options.log ?? noop,
  ...(options.proxyUrl !== undefined ? { proxyUrl: options.proxyUrl } : {}),
  ...(options.force !== undefined ? { force: options.force } : {}),
  ...(options.respectExternalSignIn !== undefined ? { respectExternalSignIn: options.respectExternalSignIn } : {}),
})

export const readPrimaryCredential = (baseDir = defaultPoolDir()): PrimaryCredential | null => readPrimaryCredentialAt(baseDir)
export const writePrimaryCredential = (cred: PrimaryCredential, baseDir = defaultPoolDir()): boolean => writePrimaryCredentialAt(cred, baseDir)
export const resolvePrimaryCredential = (pool: AccountPoolManager | undefined, options: ResolveOptions = {}): Promise<PrimaryCredential | null> =>
  resolvePrimaryCredentialAt(pool, buildCtx(options, resolveIo(options)))

export async function acquireCredentialSlot(account: ManagedAccount | undefined, pool: AccountPoolManager | undefined, options: ResolveOptions = {}): Promise<SlotLease | undefined> {
  const io = resolveIo(options)
  if (io.platform !== 'win32' || !account) return undefined
  return acquireCredentialSlotAt(account, pool, {
    ...buildCtx(options, io),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    ...(options.dispatchTimeoutMs !== undefined ? { dispatchTimeoutMs: options.dispatchTimeoutMs } : {}),
    ...(options.parallel !== undefined ? { parallel: options.parallel } : {}),
  })
}

export async function recoverPrimaryCredential(pool: AccountPoolManager | undefined, options: ResolveOptions = {}): Promise<PrimaryRecoveryResult> {
  const io = resolveIo(options)
  return io.platform !== 'win32' ? { restored: false, reason: 'already-primary' } : recoverPrimarySlotAt(pool, buildCtx(options, io))
}

export function syncPrimaryDiskToken(raw: string | null | undefined, opts: { homeDir?: string; log?: (msg: string) => void; baseDir?: string; respectExternalSignIn?: boolean } = {}): boolean {
  if (process.platform !== 'win32' || (opts.homeDir === undefined && process.env.NODE_TEST_CONTEXT !== undefined)) return false
  return syncPrimaryDiskTokenFile(raw, opts.homeDir ?? (process.env.HOME || process.env.USERPROFILE || ''), opts.log, {
    ...(opts.baseDir !== undefined ? { baseDir: opts.baseDir } : {}),
    ...(opts.respectExternalSignIn !== undefined ? { respectExternalSignIn: opts.respectExternalSignIn } : {}),
  })
}

export async function prepareAccountTokenForSpawn(opts: {
  account: ManagedAccount; quota: { getValidAccessToken(account: ManagedAccount, minValidityMs?: number): Promise<string | null> }
  poolDir: string; homeDir?: string; log?: (msg: string) => void; safetyWindowMs?: number; respectExternalSignIn?: boolean
}): Promise<boolean> {
  const tok = await opts.quota.getValidAccessToken(opts.account, opts.safetyWindowMs ?? 5 * 60_000).catch(() => null)
  if (process.platform === 'win32') {
    if (opts.account.systemHome || !opts.account.dir) {
      const raw = readPrimaryCredentialAt(opts.poolDir)?.raw
      if (raw) syncPrimaryDiskToken(raw, { baseDir: opts.poolDir, ...(opts.homeDir !== undefined ? { homeDir: opts.homeDir } : {}), ...(opts.log ? { log: opts.log } : {}), ...(opts.respectExternalSignIn !== undefined ? { respectExternalSignIn: opts.respectExternalSignIn } : {}) })
    } else ensureIsolatedDiskTokenClean(accountTokenFilePath(opts.account, opts.homeDir ?? ''), opts.log)
  }
  return tok !== null
}

export function reinstallCredential(raw: string, options: ResolveOptions = {}, label = 'primary'): boolean {
  const io = resolveIo(options)
  if (io.platform !== 'win32') return false
  const ctx = buildCtx(options, io)
  const ok = reinstallAccountCredentialAt(raw, ctx, label)
  if (ok && (options.syncPrimaryDisk ?? label === 'primary')) {
    syncPrimaryDiskToken(raw, { baseDir: ctx.baseDir, respectExternalSignIn: options.respectExternalSignIn === true, ...(options.homeDir !== undefined ? { homeDir: ctx.homeDir } : {}), ...(options.log ? { log: options.log } : {}) })
  }
  return ok
}

export { AsyncMutex, credentialSlotMutex } from '../domain/credentials/mutex.ts'
export { AbortedWaitError, SlotUnavailableError, WaitTimeoutError } from '../domain/credentials/errors.ts'
export { acquireCrossProcessSlotLock, isProcessAlive, SLOT_LOCK_NAME, SLOT_LOCK_STALE_MS, slotLockFilePath, type SlotLockData } from '../domain/credentials/lock.ts'
export { accountTokenFilePath, credentialFingerprint, findDuplicateCredentialIdentities, isNonConsumerCredential, isProtectedNonConsumerCredential, parseCredentialDoc, primaryStorePath, sameCredentialGrant, type CredentialDoc, type DuplicateIdentityReport, type PrimaryCredential } from '../domain/credentials/docs.ts'
export { type CredentialPlatform, type SlotIo } from '../domain/credentials/platform.ts'
export { type SlotLease } from '../domain/credentials/lease.ts'
export { armSlotHandoff, SLOT_HANDOFF_TIMEOUT_MS, type SlotHandoff } from '../domain/credentials/handoff.ts'
export { fastPathRunCount, isSlotSwitchPending } from '../domain/credentials/slot.ts'
export { slotGuardStats, type PrimaryRecoveryResult } from '../domain/credentials/guards.ts'
