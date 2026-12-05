import type { ManagedAccount } from '../../common/pool-types.ts'
import {
  accountTokenFilePath, credentialFingerprint, isProtectedNonConsumerCredential,
  normalizeCredentialJsonForDisk, readPrimaryCredentialAt, readTokenFileRaw,
  sameCredentialGrant, writeFileAtomic, writePrimaryCredentialAt, type PrimaryCredential,
} from './docs.ts'
import {
  assertDismissedPrimarySlotSafe, assertPrimarySlotSafeToReassert, installSlotTracked,
  restorePrimarySlotRespectingExternal, validateSecondaryCredential,
} from './external-guard.ts'
import { AbortedWaitError, SlotUnavailableError, WaitTimeoutError } from './errors.ts'
import { acquireCrossProcessSlotLock } from './lock.ts'
import { credentialSlotMutex } from './mutex.ts'
import { saveCredentialBackup } from './backup.ts'
import type { SlotLease } from './lease.ts'
import type { CredentialPlatform } from './platform.ts'
import { resolvePrimaryCredentialAt, type AccountPoolLike } from './resolve.ts'
import {
  claimSwitchTarget, currentInstalledIdentity, enterPrimaryFastRun, leavePrimaryFastRun,
  isSlotSwitchPending, pendingSwitchKeys, primaryFastRunCount, releaseSwitchTarget,
  setInstalledIdentity, slotEvents, type InstalledIdentity,
} from './switch-state.ts'
import { slotEmailMatches as slotEmailMatchesIn, slotIdentity, type AcquireInput } from './guards.ts'

export { fastPathRunCount, isSlotSwitchPending } from './switch-state.ts'
export type { AcquireInput } from './guards.ts'

function leaveInstalledIdentity(state: InstalledIdentity): void {
  if (state.holders <= 0) return
  if (--state.holders > 0) return
  if (currentInstalledIdentity() === state) setInstalledIdentity(null)
  state.finish()
}

export interface SlotAcquireOptions {
  account: ManagedAccount; pool: AccountPoolLike | undefined; io: CredentialPlatform
  baseDir: string; homeDir: string; log: (msg: string) => void; parallel: boolean
  isPrimarySlot: boolean; signal: AbortSignal | undefined; dispatchTimeoutMs: number | undefined
  proxyUrl: string | undefined; force: boolean | undefined; respectExternalSignIn: boolean
}

export async function acquireCredentialSlotAt(
  account: ManagedAccount | undefined, pool: AccountPoolLike | undefined, input: AcquireInput,
): Promise<SlotLease | undefined> {
  if (input.platform.platform !== 'win32' || !account) return undefined
  return new SlotAcquire({
    account, pool, io: input.platform, baseDir: input.baseDir, homeDir: input.homeDir, log: input.log,
    parallel: input.parallel !== false, isPrimarySlot: Boolean(account.systemHome) || !account.dir,
    signal: input.signal, dispatchTimeoutMs: input.dispatchTimeoutMs, proxyUrl: input.proxyUrl,
    force: input.force, respectExternalSignIn: input.respectExternalSignIn === true,
  }).run()
}

class SlotAcquire {
  private readonly o: SlotAcquireOptions
  private claimSwitch = false
  private requestedRaw: string | null = null
  private requestedFingerprint: string | null = null
  private switchKey = 'unknown'
  private readonly joinAbort = new AbortController()
  private joinLease: SlotLease | null = null
  private releaseMutexSlot: (() => void) | null = null
  private releaseFileLock: (() => void) | null = null
  private released = false

  constructor(opts: SlotAcquireOptions) { this.o = opts }

  async run(): Promise<SlotLease | undefined> {
    const fast = this.fastPathPrimary()
    if (fast !== null) return fast
    const requestedFile = this.o.isPrimarySlot ? null : accountTokenFilePath(this.o.account, this.o.homeDir)
    this.requestedRaw = requestedFile === null ? null : readTokenFileRaw(requestedFile)
    this.requestedFingerprint = this.o.isPrimarySlot ? null : credentialFingerprint(this.requestedRaw)
    this.switchKey = this.o.isPrimarySlot ? 'primary' : (this.requestedFingerprint ?? 'unknown')
    const immediate = this.joinInstalled()
    if (immediate !== null) {
      this.o.log("[agy-link] same-identity fast path: slot already holds this account's credential — running without exclusivity")
      return immediate
    }
    this.claim()
    const joined = await this.acquireMutexOrJoin()
    if (joined !== null) return joined
    if (this.o.signal?.aborted) { this.done(); throw new AbortedWaitError('aborted after acquiring the credential slot') }
    return this.finish()
  }

  private readSlotFresh(): string | null { return (this.o.io.readSlotFresh ?? this.o.io.readSlot)() }

  private slotEmailMatches(expected: string | undefined): boolean {
    const matches = slotEmailMatchesIn(this.o.io, expected)
    if (!matches) this.o.log('[agy-link] credential slot holds ' + (slotIdentity(this.o.io) ?? 'an unreadable document') + ' but ' + expected + ' was requested — reinstalling the credential')
    return matches
  }

  private fastPathPrimary(): SlotLease | null {
    const o = this.o
    if (!o.parallel || !o.isPrimarySlot || isSlotSwitchPending() || o.signal?.aborted) return null
    const stored = readPrimaryCredentialAt(o.baseDir)
    const live = stored ? this.readSlotFresh() : null
    if (!stored || isProtectedNonConsumerCredential(live, stored.raw) || !sameCredentialGrant(live, stored.raw) || !this.slotEmailMatches(stored.email)) return null
    enterPrimaryFastRun()
    o.log('[agy-link] same-account fast path: slot already holds the primary credential — running without exclusivity')
    let leaseReleased = false
    return {
      identity: stored.email,
      release: (): void => {
        if (leaseReleased) return
        leaseReleased = true
        leavePrimaryFastRun()
        try {
          const afterRaw = this.readSlotFresh()
          if (afterRaw && afterRaw !== stored.raw && !isProtectedNonConsumerCredential(afterRaw, stored.raw) && sameCredentialGrant(afterRaw, stored.raw) && this.slotEmailMatches(stored.email)) {
            writePrimaryCredentialAt({ raw: afterRaw, email: stored.email, savedAt: Date.now() }, o.baseDir)
          }
        } catch {}
      },
    }
  }

  private joinInstalled(): SlotLease | null {
    const o = this.o
    if (!o.parallel || o.isPrimarySlot || !this.requestedRaw || !this.requestedFingerprint || o.signal?.aborted) return null
    const state = currentInstalledIdentity()
    if (!state || state.fingerprint !== this.requestedFingerprint) return null
    for (const key of pendingSwitchKeys()) if (key !== this.switchKey) return null
    const live = this.readSlotFresh()
    if (isProtectedNonConsumerCredential(live, this.requestedRaw) || !sameCredentialGrant(live, this.requestedRaw) || !this.slotEmailMatches(o.account.email)) return null
    state.holders += 1
    let leaseReleased = false
    return { identity: o.account.email, release: () => { if (!leaseReleased) { leaseReleased = true; leaveInstalledIdentity(state) } } }
  }

  private claim(): void { if (!this.claimSwitch && this.o.parallel) { this.claimSwitch = true; claimSwitchTarget(this.switchKey) } }
  private releaseClaim(): void { if (this.claimSwitch) { this.claimSwitch = false; releaseSwitchTarget(this.switchKey) } }

  private async acquireMutexOrJoin(): Promise<SlotLease | null> {
    const waitSignal = this.o.signal ? AbortSignal.any([this.o.signal, this.joinAbort.signal]) : this.joinAbort.signal
    const tryJoin = (): void => {
      if (this.joinLease !== null) return
      const lease = this.joinInstalled()
      if (lease !== null) { this.joinLease = lease; this.joinAbort.abort() }
    }
    const onSlotInstalled = (fp: string): void => { if (fp === this.switchKey || fp === 'any') tryJoin() }
    slotEvents.on('installed', onSlotInstalled)
    const joinPoll = setInterval(tryJoin, 100)
    joinPoll.unref?.()
    let releaseMutex: (() => void) | null = null
    try {
      releaseMutex = await credentialSlotMutex.acquire({ signal: waitSignal, timeoutMs: this.o.dispatchTimeoutMs, pollMs: 5_000, shouldProceed: () => true })
    } catch (err) {
      clearInterval(joinPoll); slotEvents.off('installed', onSlotInstalled)
      if (this.joinLease !== null) {
        const lease = this.joinLease; this.releaseClaim()
        this.o.log('[agy-link] queued run joined an installed same-identity slot lease — running in parallel')
        return lease
      }
      this.releaseClaim(); throw err
    }
    clearInterval(joinPoll); slotEvents.off('installed', onSlotInstalled)
    if (this.joinLease !== null) {
      const lease = this.joinLease; this.joinLease = null; releaseMutex(); this.releaseClaim()
      this.o.log('[agy-link] queued run joined an installed same-identity slot lease — running in parallel')
      return lease
    }
    this.releaseMutexSlot = releaseMutex
    return null
  }

  private async acquireFileLock(): Promise<void> {
    if (this.o.io.platform !== 'win32') return
    try {
      this.releaseFileLock = await acquireCrossProcessSlotLock(this.o.baseDir, {
        timeoutMs: this.o.dispatchTimeoutMs, signal: this.o.signal, log: this.o.log, holder: this.o.account.alias || this.o.account.id,
      })
    } catch (err) { this.releaseClaim(); this.releaseMutexSlot?.(); throw err }
  }

  private releaseLockFileNow(): void { try { this.releaseFileLock?.(); this.releaseFileLock = null } catch {} }
  private done(): void {
    if (this.released) return
    this.released = true; this.releaseLockFileNow(); this.releaseClaim(); this.releaseMutexSlot?.(); this.releaseMutexSlot = null
  }

  private async finish(): Promise<SlotLease> {
    const o = this.o
    try {
      const primary = await resolvePrimaryCredentialAt(o.pool, {
        baseDir: o.baseDir, homeDir: o.homeDir, platform: o.io, log: o.log,
        ...(o.proxyUrl === undefined ? {} : { proxyUrl: o.proxyUrl }),
        ...(o.force === undefined ? {} : { force: o.force }),
      })
      const accountFile = accountTokenFilePath(o.account, o.homeDir)
      const accountRaw = readTokenFileRaw(accountFile)
      const accounts = o.pool?.getAccounts() ?? []
      const primaryDismissed = o.pool !== undefined && accounts.length > 0 && !accounts.some((a) => a.systemHome || a.id === 'acc_primary')
      if (!primary && (o.isPrimarySlot || !primaryDismissed)) {
        this.done()
        throw new SlotUnavailableError('Cannot verify the primary Antigravity credential, so the Windows credential slot cannot be handed over safely. Sign the primary account in again, then retry.', 'primary')
      }
      if (o.isPrimarySlot && primary) return await this.primaryLease(primary)
      await this.drainPrimaryFastRuns()
      const checked = validateSecondaryCredential(o.account.alias || o.account.id, primary?.raw, accountRaw)
      return await this.secondaryLease(primary, checked.accountRaw, accountFile, checked.fingerprint)
    } catch (err) { this.done(); throw err }
  }

  private async primaryLease(primary: PrimaryCredential): Promise<SlotLease> {
    const o = this.o
    await this.acquireFileLock()
    if (o.signal?.aborted) throw new AbortedWaitError('aborted after acquiring cross-process slot lock')
    const live = this.readSlotFresh()
    assertPrimarySlotSafeToReassert({ liveSlotRaw: live, primaryRaw: primary.raw, baseDir: o.baseDir, log: o.log, respectExternalSignIn: o.respectExternalSignIn })
    if (!this.slotEmailMatches(primary.email) || !sameCredentialGrant(live, primary.raw)) {
      o.log('[agy-link] re-asserting the primary credential into the Windows credential slot')
      installSlotTracked(o.io, primary.raw, o.baseDir, o.log, 'primary')
    }
    this.releaseLockFileNow(); this.releaseClaim(); slotEvents.emit('installed', 'primary')
    let leaseReleased = false
    return {
      identity: primary.email,
      release: (): void => {
        if (leaseReleased) return
        leaseReleased = true
        try {
          const afterRaw = this.readSlotFresh()
          if (isProtectedNonConsumerCredential(afterRaw, primary.raw)) {
            o.log('[agy-link] non-consumer / GCP Antigravity sign-in detected (during primary run) — preserving credential in Windows slot')
          } else if (sameCredentialGrant(afterRaw, primary.raw)) {
            if (afterRaw && afterRaw !== primary.raw && this.slotEmailMatches(primary.email)) writePrimaryCredentialAt({ raw: afterRaw, email: primary.email, savedAt: Date.now() }, o.baseDir)
          } else if (afterRaw) {
            if (restorePrimarySlotRespectingExternal({ io: o.io, primaryRaw: primary.raw, baseDir: o.baseDir, log: o.log, respectExternalSignIn: o.respectExternalSignIn, contextLabel: 'during primary run' })) {
              writePrimaryCredentialAt(primary, o.baseDir)
            }
          }
        } finally { this.done() }
      },
    }
  }

  private async drainPrimaryFastRuns(): Promise<void> {
    const o = this.o
    if (!o.parallel || primaryFastRunCount() <= 0) return
    const deadline = o.dispatchTimeoutMs !== undefined && o.dispatchTimeoutMs > 0 ? Date.now() + o.dispatchTimeoutMs : 0
    o.log(`[agy-link] waiting for ${primaryFastRunCount()} same-account run(s) to finish before switching the credential slot to ${o.account.alias || o.account.id}`)
    while (primaryFastRunCount() > 0) {
      if (o.signal?.aborted) throw new AbortedWaitError('aborted while waiting for same-account runs to finish')
      if (deadline !== 0 && Date.now() > deadline) throw new WaitTimeoutError(`timed out waiting for ${primaryFastRunCount()} same-account run(s) to finish before switching the credential slot`)
      await new Promise((r) => setTimeout(r, 200))
    }
  }

  private async secondaryLease(primary: PrimaryCredential | null, accountRaw: string, accountFile: string, accountFingerprint: string): Promise<SlotLease> {
    const o = this.o
    await this.acquireFileLock()
    if (o.signal?.aborted) throw new AbortedWaitError('aborted after acquiring cross-process slot lock')
    const label = o.account.alias || o.account.id
    if (primary !== null) {
      assertPrimarySlotSafeToReassert({ liveSlotRaw: this.readSlotFresh(), primaryRaw: primary.raw, baseDir: o.baseDir, log: o.log, respectExternalSignIn: o.respectExternalSignIn, actionLabel: `switching the slot to ${label}` })
    } else {
      assertDismissedPrimarySlotSafe({ liveSlotRaw: this.readSlotFresh(), accountRaw, baseDir: o.baseDir, homeDir: o.homeDir, accounts: o.pool?.getAccounts() ?? [], respectExternalSignIn: o.respectExternalSignIn })
    }
    installSlotTracked(o.io, accountRaw, o.baseDir, o.log, label)
    if (!this.slotEmailMatches(o.account.email)) {
      installSlotTracked(o.io, accountRaw, o.baseDir, o.log, label)
      if (!this.slotEmailMatches(o.account.email)) {
        this.done()
        throw new SlotUnavailableError(`The Windows credential slot still holds a different account after installing ${label}'s credential — refusing to run, because agy would authenticate as the other account.`)
      }
    }
    this.releaseLockFileNow()
    const state: InstalledIdentity = {
      fingerprint: accountFingerprint, holders: 1,
      finish: (): void => {
        try {
          const afterRaw = this.readSlotFresh()
          const afterFingerprint = credentialFingerprint(afterRaw)
          if (!isProtectedNonConsumerCredential(afterRaw, accountRaw) && sameCredentialGrant(afterRaw, accountRaw)) {
            if (afterRaw && afterRaw !== accountRaw && this.slotEmailMatches(o.account.email)) {
              const diskRaw = normalizeCredentialJsonForDisk(afterRaw)
              if (diskRaw && readTokenFileRaw(accountFile) === accountRaw && writeFileAtomic(accountFile, diskRaw)) saveCredentialBackup(accountFile, diskRaw)
            }
          } else if (afterFingerprint !== null) {
            o.log(`[agy-link] credential slot was replaced during ${label}'s run — refusing to write a foreign credential into the account file`)
          }
        } finally {
          try {
            if (primary !== null) restorePrimarySlotRespectingExternal({ io: o.io, primaryRaw: primary.raw, baseDir: o.baseDir, log: o.log, respectExternalSignIn: o.respectExternalSignIn, contextLabel: `after ${label}'s run` })
          } finally { this.done() }
        }
      },
    }
    setInstalledIdentity(state); this.releaseClaim(); slotEvents.emit('installed', accountFingerprint)
    let leaseReleased = false
    return { identity: o.account.email, release: () => { if (!leaseReleased) { leaseReleased = true; leaveInstalledIdentity(state) } } }
  }
}
