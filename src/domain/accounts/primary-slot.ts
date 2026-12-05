import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { clearFastIoCaches } from '../../common/fast-io.ts'
import type { AccountPoolData, ManagedAccount } from '../../common/pool-types.ts'

export const PRIMARY_DEFAULT_ALIAS = 'Primary account (system sign-in)'
export const isPrimarySlot = (acc: ManagedAccount | undefined): boolean => acc?.systemHome === true || acc?.id === 'acc_primary'
export function markPrimaryRemoved(data: AccountPoolData, removed: ManagedAccount | undefined): void { if (isPrimarySlot(removed)) data.primarySeeded = true }

export function settleRemovedAccount(data: AccountPoolData, removed: ManagedAccount | undefined, baseDir: string): void {
  if (removed && data.primaryAccountId === removed.id) data.primaryAccountId = undefined
  if (data.accounts.length === 0) delete data.primaryDismissed
  else if (isPrimarySlot(removed)) data.primaryDismissed = true
  if (isPrimarySlot(removed)) {
    for (const f of ['.primary-credential.json', '.last-installed-fingerprint.json']) try { rmSync(join(baseDir, f), { force: true }) } catch {}
    clearFastIoCaches()
  }
  markPrimaryRemoved(data, removed)
}

export interface PrimarySlotIo { markKnown(id: string): void; persist(): void }

export function materializePrimaryAccount(data: AccountPoolData, io: PrimarySlotIo, opts: { proxyUrl?: string; alias?: string; now?: number } = {}): ManagedAccount {
  const alias = opts.alias?.trim() ?? ''
  const existing = data.accounts.find((a) => a.systemHome === true) ?? data.accounts.find((a) => a.id === 'acc_primary')
  if (existing) {
    let changed = false
    if (existing.systemHome !== true || existing.dir !== '') { existing.systemHome = true; existing.dir = ''; changed = true }
    if (alias) { existing.alias = alias; existing.defaultAlias = false; changed = true }
    if (opts.proxyUrl && !existing.proxyUrl) { existing.proxyUrl = opts.proxyUrl; changed = true }
    if (data.primaryAccountId !== existing.id) { data.primaryAccountId = existing.id; changed = true }
    if (data.primarySeeded !== true) { data.primarySeeded = true; changed = true }
    if (data.primaryDismissed) { delete data.primaryDismissed; changed = true }
    if (changed) io.persist()
    return existing
  }
  const account: ManagedAccount = {
    id: 'acc_primary', alias: alias || PRIMARY_DEFAULT_ALIAS, defaultAlias: !alias, dir: '', systemHome: true,
    ...(opts.proxyUrl ? { proxyUrl: opts.proxyUrl } : {}), enabled: true, createdAt: opts.now ?? Date.now(), cooldowns: {}, quotas: {},
  }
  data.accounts.unshift(account); data.primaryAccountId = account.id; data.primarySeeded = true; delete data.primaryDismissed
  io.markKnown(account.id); io.persist()
  return account
}
