import type { ManagedAccount } from '../../common/pool-types.ts'
import { accountTokenFilePath, isNonConsumerCredential, parseCredentialDoc, readPrimaryCredentialAt, readTokenFileRaw, writePrimaryCredentialAt, type PrimaryCredential } from './docs.ts'
import type { CredentialPlatform } from './platform.ts'

export interface AccountPoolLike { getAccounts(): readonly ManagedAccount[] }
export interface ResolvePrimaryInput { baseDir: string; homeDir: string; platform: CredentialPlatform; proxyUrl?: string; log?: (message: string) => void; force?: boolean }

export async function resolvePrimaryCredentialAt(pool: AccountPoolLike | undefined, input: ResolvePrimaryInput): Promise<PrimaryCredential | null> {
  const { baseDir, homeDir, proxyUrl, force, platform } = input
  const log = input.log ?? ((): void => {})
  const accounts = pool?.getAccounts() ?? []
  const primary = accounts.find((a) => a.systemHome) ?? accounts.find((a) => a.id === 'acc_primary')
  if (pool !== undefined && accounts.length > 0 && !primary) {
    log('[agy-link] no system-HOME primary account in pool; skipping primary credential resolution')
    return null
  }
  const stored = readPrimaryCredentialAt(baseDir)
  if (stored && force !== true) return stored
  const expectedEmail = primary?.email
  const candidates: Array<{ where: string; raw: string | null }> = []
  if (primary) candidates.push({ where: 'primary token file', raw: readTokenFileRaw(accountTokenFilePath(primary, homeDir)) })
  if (platform.platform === 'win32') candidates.push({ where: 'credential slot', raw: (platform.readSlotFresh ?? platform.readSlot)() })

  for (const c of candidates) {
    if (!c.raw) continue
    if (isNonConsumerCredential(c.raw)) { log(`[agy-link] primary credential candidate "${c.where}" is a non-consumer / GCP credential — skipped`); continue }
    if (!parseCredentialDoc(c.raw)?.refreshToken) { log(`[agy-link] primary credential candidate "${c.where}" has no refresh token — skipped`); continue }
    const email = await platform.identify(c.raw, proxyUrl)
    if (!email) continue
    if (expectedEmail && email.toLowerCase() !== expectedEmail.toLowerCase()) {
      log(`[agy-link] primary credential candidate "${c.where}" belongs to ${email}, expected ${expectedEmail} — skipped`)
      continue
    }
    const cred: PrimaryCredential = { raw: c.raw, email, savedAt: Date.now() }
    writePrimaryCredentialAt(cred, baseDir)
    log(`[agy-link] adopted primary credential from ${c.where} <${email}>`)
    return cred
  }
  log('[agy-link] could not verify a primary credential; slot handoff disabled to protect the system login')
  return null
}
