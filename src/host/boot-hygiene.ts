// Boot-time pool hygiene: session store pruning, plan-tier healing, keychains, and primary slot verification.
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { findDuplicateEmailGroups } from '../common/account-duplicates.ts'
import { writeFileAtomicSync } from '../common/atomic-write.ts'
import { macFileAuthOnly } from '../common/config.ts'
import { statSafe } from '../common/fast-io.ts'
import { resolveAccountPlanTier } from '../common/plan-tier.ts'
import { unwrapGoKeyringPayload } from '../runtime/agy/keychain.ts'
import { hasRefreshToken, readAccountCredential, saveCredentialBackup } from './credential-backup.ts'
import { findDuplicateCredentialIdentities, resolvePrimaryCredential } from './credential-slot.ts'
import { ensureIsolatedKeychain, purgeStaleIsolatedKeychain, repairMacSystemKeychain } from './runner.ts'
import type { HostServices } from './services.ts'
import { detectSystemProxy } from './wincred.ts'

export function restoreTokenFromMacKeychain(accDir: string, tokenFile: string, log?: (msg: string) => void): string | null {
  if (process.platform !== 'darwin' || macFileAuthOnly()) return null
  const kcDir = join(accDir, 'Library', 'Keychains')
  const targetKc = [join(kcDir, 'login.keychain-db'), join(kcDir, 'login.keychain')].find((p) => statSafe(p) !== null)
  if (!targetKc) return null
  try {
    const raw = execFileSync('security', ['find-generic-password', '-s', 'gemini', '-a', 'antigravity', '-w', targetKc], {
      encoding: 'utf8', timeout: 3000, windowsHide: true,
    }).trim()
    if (!raw) return null
    const jsonStr = unwrapGoKeyringPayload(raw)
    if (!hasRefreshToken(jsonStr)) return null
    writeFileAtomicSync(tokenFile, jsonStr, 0o600)
    saveCredentialBackup(tokenFile, jsonStr)
    log?.(`[agy-link] restored account credential from macOS isolated keychain for ${accDir}`)
    return jsonStr
  } catch { return null }
}

export function runBootHygiene(services: HostServices): void {
  const { pool, store, log, getConfig } = services
  const accounts = pool.getAccounts()
  try {
    store.cleanupStaleAccounts(new Set(accounts.map((a) => a.id)))
    const pruned = store.pruneStaleBindings()
    if (pruned > 0) log(`pruned ${pruned} expired session binding(s)`)
  } catch { /* best effort */ }
  try {
    let healed = 0
    for (const acc of accounts) {
      const resolved = resolveAccountPlanTier(acc)
      if (resolved !== undefined && resolved !== acc.planTier) { pool.setAccountPlanTier(acc.id, resolved); healed++ }
    }
    if (healed > 0) log(`corrected ${healed} stale plan-tier badge(s)`)
  } catch { /* best effort */ }
  try {
    for (const g of findDuplicateEmailGroups(accounts)) {
      log(`WARNING: the same Google account is in the pool more than once (${g.email}): ${g.aliases.join(', ')} — remove the extra row`)
    }
  } catch { /* best effort */ }
  if (process.platform === 'darwin') {
    try { if (repairMacSystemKeychain()) log('repaired macOS system keychain settings (restored real login keychain)') } catch { /* ignore */ }
  }
  let kcProvisioned = 0
  for (const acc of accounts) {
    if (!acc.dir || acc.systemHome) continue
    purgeStaleIsolatedKeychain(acc.dir)
    if (ensureIsolatedKeychain(acc.dir)) kcProvisioned++
    const tokenFile = join(acc.dir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
    let token = readAccountCredential(tokenFile, log)
    if (!token && process.platform === 'darwin') token = restoreTokenFromMacKeychain(acc.dir, tokenFile, log)
    if (!token && !acc.authRequired) {
      pool.markAuthRequired?.(acc.id, 'credential file is missing or corrupted')
      log(`account ${acc.alias || acc.id} has no valid credential file; marked as auth_required`)
    } else if (token && acc.authRequired && (acc.authError?.includes('credential file') || acc.authError?.includes('stored credential'))) {
      pool.clearAuthRequired?.(acc.id)
      log(`account ${acc.alias || acc.id} credential restored; cleared auth_required flag`)
    }
  }
  if (kcProvisioned > 0) log(`provisioned isolated keychains for ${kcProvisioned} pool account(s)`)
  if (process.platform === 'win32') {
    if (accounts.some((a) => a.systemHome || a.id === 'acc_primary')) {
      void resolvePrimaryCredential(pool, { baseDir: pool.dir, log, proxyUrl: getConfig().proxyUrl || detectSystemProxy() })
        .then((cred) => { if (cred) log('primary credential verified' + (cred.email ? ` <${cred.email}>` : '')) })
        .catch(() => undefined)
    }
    for (const dupe of findDuplicateCredentialIdentities(accounts, homedir())) {
      log('WARNING: accounts share one credential identity (their login was overwritten — sign in again): ' + dupe.locations.join(', '))
    }
  }
}
