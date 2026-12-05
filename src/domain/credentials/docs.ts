import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tryWriteFileAtomic } from '../../common/atomic-write.ts'
import { clearFastIoCaches, readJsonCached, readTextCached } from '../../common/fast-io.ts'
import { unwrapGoKeyringPayload } from '../../common/go-keyring.ts'
import type { ManagedAccount } from '../../common/pool-types.ts'
import { readAccountCredential, saveCredentialBackup } from './backup.ts'

const PRIMARY_STORE_FILE = '.primary-credential.json'
const LAST_INSTALLED_FILE = '.last-installed-fingerprint.json'

export interface CredentialDoc {
  accessToken?: string; refreshToken?: string; expiryMs?: number
  authMethod?: string; projectId?: string; wifProvider?: string; email?: string
}

export function parseCredentialDoc(raw: string | null | undefined): CredentialDoc | null {
  if (!raw) return null
  let parsed: unknown
  try { parsed = JSON.parse(unwrapGoKeyringPayload(raw)) } catch { return null }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const outer = parsed as Record<string, unknown>
  const inner = typeof outer.token === 'object' && outer.token !== null ? (outer.token as Record<string, unknown>) : outer
  const str = (...keys: string[]): string | undefined => {
    for (const k of keys) { const v = inner[k]; if (typeof v === 'string' && v) return v }
    return undefined
  }
  const fieldOf = (sources: readonly Record<string, unknown>[], ...keys: string[]): string | undefined => {
    for (const k of keys) for (const src of sources) { const v = src[k]; if (typeof v === 'string' && v.trim() !== '') return v.trim() }
    return undefined
  }
  const rawExpiry = inner.expiry ?? inner.expiryMs
  let expiryMs: number | undefined
  if (typeof rawExpiry === 'number' && Number.isFinite(rawExpiry)) expiryMs = rawExpiry < 1e11 ? rawExpiry * 1000 : rawExpiry
  else if (typeof rawExpiry === 'string') { const ms = Date.parse(rawExpiry); if (!Number.isNaN(ms)) expiryMs = ms }
  return {
    accessToken: str('access_token', 'accessToken'),
    refreshToken: str('refresh_token', 'refreshToken'),
    expiryMs,
    authMethod: fieldOf([outer, inner], 'auth_method', 'authMethod'),
    projectId: fieldOf([outer, inner], 'project_id', 'projectId'),
    wifProvider: fieldOf([outer, inner], 'wif_provider', 'wifProvider'),
    email: fieldOf([inner, outer], 'id_token_email', 'idTokenEmail', 'email'),
  }
}

export function isNonConsumerCredential(raw: string | null | undefined): boolean {
  const doc = parseCredentialDoc(raw)
  if (!doc) return false
  const method = doc.authMethod?.trim().toLowerCase()
  return Boolean((method && method !== 'consumer' && method !== 'oauth-personal') || doc.projectId?.trim() || doc.wifProvider?.trim())
}

export const isProtectedNonConsumerCredential = (liveRaw: string | null | undefined, targetRaw: string | null | undefined): boolean =>
  isNonConsumerCredential(liveRaw) && !isNonConsumerCredential(targetRaw)

export function extractRefreshToken(input: string | null | undefined): string | null {
  if (!input || typeof input !== 'string') return null
  const trimmedInput = input.trim()
  if (!trimmedInput) return null
  const trimmed = unwrapGoKeyringPayload(trimmedInput).trim()
  if (!trimmed) return null
  if (trimmed.startsWith('{') || trimmed.endsWith('}')) {
    try { const rt = parseCredentialDoc(trimmed)?.refreshToken?.trim(); if (rt) return rt } catch {}
  }
  const match = trimmed.match(/"refresh_token"\s*:\s*"([^"]+)"/i) ?? trimmed.match(/"refreshToken"\s*:\s*"([^"]+)"/i)
  if (match?.[1]?.trim()) return match[1].trim()
  const unquoted = trimmed.replace(/^["']|["']$/g, '').trim()
  return unquoted.length > 0 ? unquoted : null
}

export function credentialFingerprint(raw: string | null | undefined): string | null {
  const doc = parseCredentialDoc(raw)
  if (!doc) return null
  return doc.refreshToken ? 'r:' + doc.refreshToken : doc.accessToken ? 'a:' + doc.accessToken : null
}

export function sameCredentialGrant(a: string | null | undefined, b: string | null | undefined): boolean {
  const docA = parseCredentialDoc(a), docB = parseCredentialDoc(b)
  return Boolean(docA?.refreshToken && docB?.refreshToken && docA.refreshToken === docB.refreshToken)
}

export function sameCredentialTokenState(a: string | null | undefined, b: string | null | undefined): boolean {
  const docA = parseCredentialDoc(a), docB = parseCredentialDoc(b)
  return Boolean(docA?.refreshToken && docB?.refreshToken && docA.refreshToken === docB.refreshToken && docA.accessToken && docB.accessToken && docA.accessToken === docB.accessToken && docA.expiryMs === docB.expiryMs)
}

export function isSlotAtLeastAsFresh(liveRaw: string | null | undefined, targetRaw: string | null | undefined): boolean {
  const liveDoc = parseCredentialDoc(liveRaw), targetDoc = parseCredentialDoc(targetRaw)
  if (!liveDoc?.refreshToken || !targetDoc?.refreshToken || liveDoc.refreshToken !== targetDoc.refreshToken) return false
  if (liveDoc.accessToken && targetDoc.accessToken && liveDoc.accessToken === targetDoc.accessToken && liveDoc.expiryMs === targetDoc.expiryMs) return true
  return Boolean(liveDoc.accessToken && typeof liveDoc.expiryMs === 'number' && typeof targetDoc.expiryMs === 'number' && liveDoc.expiryMs > targetDoc.expiryMs)
}

export function readTokenFileRaw(file: string): string | null {
  const raw = readAccountCredential(file)
  return raw && raw.trim() ? raw : null
}

export function isExternalCredentialGrant(liveRaw: string | null | undefined, primaryRaw: string | null | undefined, baseDir?: string): boolean {
  if (!liveRaw) return false
  if (isProtectedNonConsumerCredential(liveRaw, primaryRaw)) return true
  if (sameCredentialGrant(liveRaw, primaryRaw)) return false
  const liveHash = hashCredentialFingerprint(liveRaw)
  if (!liveHash) return false
  if (baseDir) {
    const lastInstalled = readLastInstalledFingerprintAt(baseDir)
    if (lastInstalled !== null && liveHash === lastInstalled) return false
  }
  return true
}

export function isExternalDiskSignIn(existingRaw: string | null | undefined, primaryRaw: string | null | undefined, baseDir?: string): boolean {
  if (!isExternalCredentialGrant(existingRaw, primaryRaw, baseDir)) return false
  return isProtectedNonConsumerCredential(existingRaw, primaryRaw) || Boolean(parseCredentialDoc(existingRaw)?.refreshToken)
}

export function writeFileAtomic(file: string, data: string): boolean {
  const ok = tryWriteFileAtomic(file, data)
  if (ok) clearFastIoCaches()
  return ok
}

export const accountTokenFilePath = (account: ManagedAccount, homeDir: string): string =>
  join(account.dir || homeDir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')

export const isWslUncPath = (p: string | undefined): boolean =>
  typeof p === 'string' && /^(?:\\\\|\/\/)(?:wsl\.localhost|wsl\$)(?:[\\/]|$)/i.test(p.trim())

export function normalizeCredentialJsonForDisk(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null
  const unwrapped = unwrapGoKeyringPayload(raw).trim()
  if (!unwrapped) return null
  try { JSON.parse(unwrapped) } catch { return null }
  return parseCredentialDoc(unwrapped)?.refreshToken ? unwrapped : null
}

export function syncPrimaryDiskTokenFile(raw: string | null | undefined, homeDir: string, log?: (msg: string) => void, opts: { baseDir?: string; respectExternalSignIn?: boolean } = {}): boolean {
  if (!homeDir?.trim()) return false
  const plain = normalizeCredentialJsonForDisk(raw)
  if (!plain) return false
  const dir = join(homeDir, '.gemini', 'antigravity-cli')
  const file = join(dir, 'antigravity-oauth-token')
  const existing = readTextCached(file)
  if (existing && existing.trim() !== '') {
    if (isProtectedNonConsumerCredential(existing, plain)) {
      log?.('[agy-link] non-consumer / GCP Antigravity sign-in detected in the file-based token — preserving it')
      return false
    }
    if (isExternalDiskSignIn(existing, plain, opts.baseDir)) {
      if (opts.respectExternalSignIn === true) {
        log?.('[agy-link] external standalone AGY sign-in detected in the file-based token — preserving it (respectExternalSignIn)')
        return false
      }
      log?.('[agy-link] notice: file-based token holds an external standalone AGY sign-in; enable respectExternalSignIn to preserve it')
    } else if (!existing.trim().startsWith('go-keyring-base64:') && isSlotAtLeastAsFresh(existing, plain)) {
      return true
    }
  }
  try { mkdirSync(dir, { recursive: true }) } catch {}
  if (!writeFileAtomic(file, plain)) return false
  saveCredentialBackup(file, plain)
  log?.('[agy-link] synced primary credential to disk token file for file-based/WSL auth')
  return true
}

export function ensureIsolatedDiskTokenClean(accountFile: string, log?: (msg: string) => void): boolean {
  const raw = readAccountCredential(accountFile, log)
  if (!raw) return false
  if (raw.trim().startsWith('go-keyring-base64:')) {
    const plain = normalizeCredentialJsonForDisk(raw)
    if (plain && writeFileAtomic(accountFile, plain)) {
      saveCredentialBackup(accountFile, plain)
      log?.('[agy-link] unwrapped keyring-encoded isolated account token file to plain JSON')
      return true
    }
  }
  return Boolean(parseCredentialDoc(raw)?.refreshToken)
}

export interface PrimaryCredential { raw: string; email?: string; savedAt: number }
export const primaryStorePath = (baseDir: string): string => join(baseDir, PRIMARY_STORE_FILE)

export function readPrimaryCredentialAt(baseDir: string): PrimaryCredential | null {
  const parsed = readJsonCached<Partial<PrimaryCredential> | null>(primaryStorePath(baseDir), null)
  if (parsed && typeof parsed.raw === 'string' && parsed.raw.trim() && credentialFingerprint(parsed.raw)) {
    return { raw: parsed.raw, email: typeof parsed.email === 'string' ? parsed.email : undefined, savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : 0 }
  }
  return null
}

export function writePrimaryCredentialAt(cred: PrimaryCredential, baseDir: string): boolean {
  try { mkdirSync(baseDir, { recursive: true }) } catch {}
  return writeFileAtomic(primaryStorePath(baseDir), JSON.stringify(cred, null, 2))
}

export function hashCredentialFingerprint(raw: string | null | undefined): string | null {
  const fp = credentialFingerprint(raw)
  return fp ? createHash('sha256').update(fp).digest('hex') : null
}

export const lastInstalledFingerprintPath = (baseDir: string): string => join(baseDir, LAST_INSTALLED_FILE)

export function readLastInstalledFingerprintAt(baseDir: string): string | null {
  const parsed = readJsonCached<{ hash?: unknown } | null>(lastInstalledFingerprintPath(baseDir), null)
  return parsed && typeof parsed.hash === 'string' && parsed.hash.length === 64 ? parsed.hash : null
}

export function writeLastInstalledFingerprintAt(raw: string | null | undefined, baseDir: string): boolean {
  const hash = hashCredentialFingerprint(raw)
  if (!hash) return false
  try { mkdirSync(baseDir, { recursive: true }) } catch {}
  return writeFileAtomic(lastInstalledFingerprintPath(baseDir), JSON.stringify({ hash, updatedAt: Date.now() }, null, 2))
}

export interface DuplicateIdentityReport { fingerprint: string; locations: string[] }

export function findDuplicateCredentialIdentities(accounts: readonly ManagedAccount[], homeDir: string): DuplicateIdentityReport[] {
  const byFp = new Map<string, string[]>()
  for (const account of accounts) {
    const fp = credentialFingerprint(readTokenFileRaw(accountTokenFilePath(account, homeDir)))
    if (!fp) continue
    const list = byFp.get(fp) ?? []
    list.push(account.alias || account.id)
    byFp.set(fp, list)
  }
  const reports: DuplicateIdentityReport[] = []
  for (const [fingerprint, locations] of byFp) if (locations.length > 1) reports.push({ fingerprint, locations })
  return reports
}
