import { execFile } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { writeFileAtomicSync } from '../../common/atomic-write.ts'
import { macFileAuthOnly } from '../../common/config.ts'
import { readTextCached, statSafe } from '../../common/fast-io.ts'
import type { ManagedAccount } from '../../common/pool-types.ts'
import { shouldMarkAuthRequired } from '../../common/types.ts'
import { normalizeStoredToken, type StoredToken } from '../../domain/quota/identity.ts'
import { formatLocalIso, refreshTokens } from '../../host/oauth.ts'
import { readWindowsCredentialRawAsync } from '../../host/wincred.ts'
import { readAccountCredential, saveCredentialBackup } from '../../domain/credentials/backup.ts'
import { isExternalDiskSignIn, isNonConsumerCredential } from '../../domain/credentials/docs.ts'
import { unwrapGoKeyringPayload } from '../../runtime/agy/keychain.ts'

export interface PrimaryCredentialLike { raw: string; email?: string; savedAt: number }
export interface CredentialDocLike { accessToken?: string; refreshToken?: string; expiryMs?: number; email?: string }
export interface RefreshedTokenInput { access_token: string; expiryMs?: number; refresh_token?: string }
export interface QuotaTokenPool { readonly dir: string; clearAuthRequired(id: string): void; markAuthRequired(id: string, reason?: string): void }

export interface QuotaTokenDeps {
  pool: QuotaTokenPool
  proxyFor(account: ManagedAccount): string | undefined
  readSystemKeychainToken(): Promise<StoredToken | null>
  getStoredToken(account: ManagedAccount, allowKeychainFallback?: boolean): Promise<StoredToken | null>
  persistRefreshedToken(account: ManagedAccount, tokens: RefreshedTokenInput, expectedRefreshToken?: string): void
  readPrimaryCredential(baseDir: string): PrimaryCredentialLike | null
  writePrimaryCredential(cred: PrimaryCredentialLike, baseDir: string): boolean
  parseCredentialDoc(raw: string | null | undefined): CredentialDocLike | null
  respectExternalSignIn?: boolean
}

const LINUX_DBUS_PY = [
  'import dbus, sys', 'try:', '    bus = dbus.SessionBus()',
  '    svc = bus.get_object("org.freedesktop.secrets", "/org/freedesktop/secrets")',
  '    iface = dbus.Interface(svc, "org.freedesktop.Secret.Service")',
  '    sp = iface.OpenSession("plain", "")[1]',
  '    res = iface.SearchItems({"service": "gemini", "username": "antigravity"})',
  '    if res and res[0]:',
  '        item = bus.get_object("org.freedesktop.secrets", res[0][0])',
  '        sec = dbus.Interface(item, "org.freedesktop.Secret.Item").GetSecret(sp)',
  '        sys.stdout.write(bytes(sec[2]).decode("utf-8"))',
  'except Exception:', '    pass',
].join('\n')

export function parseGoKeyringPayload(raw: string): StoredToken | null {
  try {
    const tok = normalizeStoredToken(JSON.parse(unwrapGoKeyringPayload(raw)) as Record<string, unknown>)
    return tok && (tok.accessToken || tok.refreshToken) ? tok : null
  } catch { return null }
}

function execFileT(file: string, args: readonly string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, [...args], { encoding: 'utf8', timeout: timeoutMs, windowsHide: true }, (err, stdout) =>
      err != null ? reject(err) : resolve(typeof stdout === 'string' ? stdout : String(stdout)))
  })
}

async function readMacKeychainAt(home: string, requireFile = false): Promise<StoredToken | null> {
  const kc = [join(home, 'Library', 'Keychains', 'login.keychain-db'), join(home, 'Library', 'Keychains', 'login.keychain')].find((p) => statSafe(p) !== null)
  if (requireFile && !kc) return null
  try {
    const args = ['find-generic-password', '-s', 'gemini', '-a', 'antigravity', '-w', ...(kc ? [kc] : [])]
    const raw = (await execFileT('security', args, 3000)).trim()
    return raw ? parseGoKeyringPayload(raw) : null
  } catch { return null }
}

export async function readLinuxSecretToken(): Promise<StoredToken | null> {
  if (process.platform !== 'linux') return null
  try {
    const raw = (await execFileT('secret-tool', ['lookup', 'service', 'gemini', 'username', 'antigravity'], 3000)).trim()
    const tok = raw ? parseGoKeyringPayload(raw) : null
    if (tok) return tok
  } catch {}
  for (const pyBin of ['python3', 'python']) {
    try {
      const raw = (await execFileT(pyBin, ['-c', LINUX_DBUS_PY], 4000)).trim()
      const tok = raw ? parseGoKeyringPayload(raw) : null
      if (tok) return tok
    } catch {}
  }
  return null
}

export async function readMacKeychainToken(): Promise<StoredToken | null> {
  return process.platform === 'darwin' && !macFileAuthOnly() ? readMacKeychainAt(homedir()) : null
}

export async function readWindowsCredentialToken(): Promise<StoredToken | null> {
  if (process.platform !== 'win32') return null
  try {
    const raw = await readWindowsCredentialRawAsync('gemini:antigravity')
    return raw && !isNonConsumerCredential(raw) ? parseGoKeyringPayload(raw) : null
  } catch { return null }
}

export function readSystemKeychainToken(): Promise<StoredToken | null> {
  if (process.platform === 'darwin') return readMacKeychainToken()
  if (process.platform === 'linux') return readLinuxSecretToken()
  if (process.platform === 'win32') return readWindowsCredentialToken()
  return Promise.resolve(null)
}

export const cliTokenSource = (platform: string, account: { systemHome?: boolean; dir?: string }): 'slot' | 'stored' =>
  platform === 'win32' && (account.systemHome === true || !account.dir) ? 'slot' : 'stored'

export const quotaTokenFilePath = (account: ManagedAccount): string =>
  join(account.systemHome || !account.dir ? homedir() : account.dir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')

export async function getStoredToken(deps: QuotaTokenDeps, account: ManagedAccount, allowKeychainFallback = true): Promise<StoredToken | null> {
  const isPrimary = Boolean(account.systemHome || !account.dir)
  let disk: StoredToken | null = null
  try {
    const file = quotaTokenFilePath(account)
    const content = isPrimary ? readTextCached(file) : readAccountCredential(file)
    if (content !== null) {
      const tok = normalizeStoredToken(JSON.parse(content) as Record<string, unknown>)
      if (tok && (tok.accessToken || tok.refreshToken)) disk = tok
    }
  } catch {}

  if (isPrimary) {
    if (process.platform === 'win32') {
      const stored = deps.readPrimaryCredential(deps.pool.dir)
      const st = stored ? deps.parseCredentialDoc(stored.raw) : null
      if (st && (st.accessToken || st.refreshToken)) return st
    }
    if (allowKeychainFallback) {
      const kc = await deps.readSystemKeychainToken()
      if (kc && (kc.accessToken || kc.refreshToken)) return kc
    }
  }
  if (disk) return disk
  if (account.dir && !account.systemHome && process.platform === 'darwin' && allowKeychainFallback && !macFileAuthOnly()) {
    return readMacKeychainAt(account.dir, true)
  }
  return null
}

function buildConsumerDoc(accessToken: string, refreshToken: string | undefined, expiryMs: number | undefined, email: string | undefined, tokenType = 'Bearer', authMethod = 'consumer', fallbackExpiry?: unknown) {
  const expiryIso = expiryMs ? formatLocalIso(expiryMs) : undefined
  return {
    token: {
      access_token: accessToken, token_type: tokenType,
      ...(refreshToken ? { refresh_token: refreshToken } : {}),
      ...(expiryIso ? { expiry: expiryIso } : fallbackExpiry !== undefined ? { expiry: fallbackExpiry } : {}),
    },
    auth_method: authMethod,
    ...(email ? { id_token_email: email } : {}),
  }
}

export function persistRefreshedToken(deps: QuotaTokenDeps, account: ManagedAccount, tokens: RefreshedTokenInput, expectedRefreshToken?: string): void {
  const file = quotaTokenFilePath(account)
  const isPrimary = Boolean(account.systemHome || !account.dir)
  const isWinPrimary = process.platform === 'win32' && isPrimary
  try {
    const existingRaw = readTextCached(file)
    const existingRefresh = existingRaw !== null ? deps.parseCredentialDoc(existingRaw)?.refreshToken : undefined
    const grantMatchesDisk = !expectedRefreshToken || !existingRefresh || existingRefresh === expectedRefreshToken
    if ((!grantMatchesDisk && !isWinPrimary) || (!isWinPrimary && isPrimary && isNonConsumerCredential(existingRaw))) return
    if (isWinPrimary && (isNonConsumerCredential(existingRaw) || !grantMatchesDisk)) {
      const stored = deps.readPrimaryCredential(deps.pool.dir)
      if (isNonConsumerCredential(existingRaw) || (deps.respectExternalSignIn === true && isExternalDiskSignIn(existingRaw, stored?.raw, deps.pool.dir))) {
        const rt = tokens.refresh_token ?? expectedRefreshToken ?? deps.parseCredentialDoc(stored?.raw)?.refreshToken
        if (rt) {
          const email = stored?.email ?? deps.parseCredentialDoc(stored?.raw)?.email ?? account.email
          deps.writePrimaryCredential({ raw: JSON.stringify(buildConsumerDoc(tokens.access_token, rt, tokens.expiryMs, email)), email, savedAt: Date.now() }, deps.pool.dir)
        }
        return
      }
    }
    if (process.platform !== 'win32' && isPrimary && existingRaw === null && expectedRefreshToken) return
    mkdirSync(dirname(file), { recursive: true })
    let existing: Record<string, unknown> = {}
    if (existingRaw !== null && grantMatchesDisk) { try { existing = JSON.parse(existingRaw) as Record<string, unknown> } catch {} }
    const src = typeof existing.token === 'object' && existing.token !== null ? (existing.token as Record<string, unknown>) : existing
    const refreshToken = tokens.refresh_token ?? (typeof src.refresh_token === 'string' ? src.refresh_token : undefined) ?? (typeof src.refreshToken === 'string' ? src.refreshToken : undefined) ?? (!grantMatchesDisk ? expectedRefreshToken : undefined)
    const pickStr = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined)
    const idTokenEmail = pickStr(existing.id_token_email) ?? pickStr(src.id_token_email) ?? pickStr(account.email)
    const raw = JSON.stringify(buildConsumerDoc(tokens.access_token, refreshToken, tokens.expiryMs, idTokenEmail, typeof src.token_type === 'string' ? src.token_type : 'Bearer', typeof existing.auth_method === 'string' ? existing.auth_method : 'consumer', src.expiry))
    writeFileAtomicSync(file, raw, 0o600)
    try { chmodSync(file, 0o600) } catch {}
    if ((account.dir && !account.systemHome) || isWinPrimary) saveCredentialBackup(file, raw)
  } catch {}
  if (isWinPrimary) {
    try {
      const fresh = readFileSync(file, 'utf8')
      if (deps.parseCredentialDoc(fresh)?.refreshToken) {
        deps.writePrimaryCredential({ raw: fresh, email: deps.readPrimaryCredential(deps.pool.dir)?.email, savedAt: Date.now() }, deps.pool.dir)
      }
    } catch {}
  }
}

export function isCurrentAccountGrant(deps: QuotaTokenDeps, account: ManagedAccount, refreshToken: string): boolean {
  if (account.systemHome || !account.dir) return true
  const raw = readTextCached(quotaTokenFilePath(account))
  try { return raw !== null && deps.parseCredentialDoc(raw)?.refreshToken === refreshToken } catch { return false }
}

export function getValidAccessToken(deps: QuotaTokenDeps, account: ManagedAccount, tokenRefreshInFlight: Map<string, Promise<string | null>>, minValidityMs?: number): Promise<string | null> {
  const tier = (minValidityMs ?? 60_000) > 60_000 ? `cli:${Math.round((minValidityMs ?? 60_000) / 1000)}` : 'std'
  const key = `${account.id}::${tier}`
  const existing = tokenRefreshInFlight.get(key)
  if (existing !== undefined) return existing
  const attempt = getValidAccessTokenUncached(deps, account, minValidityMs).finally(() => tokenRefreshInFlight.delete(key))
  tokenRefreshInFlight.set(key, attempt)
  return attempt
}

export const isAccessTokenFresh = (tok: { accessToken?: string; expiryMs?: number }, now = Date.now(), bufferMs = 60_000): boolean =>
  Boolean(tok.accessToken) && typeof tok.expiryMs === 'number' && tok.expiryMs > now + bufferMs

async function getValidAccessTokenUncached(deps: QuotaTokenDeps, account: ManagedAccount, minValidityMs?: number): Promise<string | null> {
  const tok = await deps.getStoredToken(account)
  if (!tok) return null
  if (tok.accessToken && isAccessTokenFresh(tok, Date.now(), minValidityMs)) return tok.accessToken
  if (tok.refreshToken) {
    try {
      const refreshed = await refreshTokens(tok.refreshToken, deps.proxyFor(account), account.id)
      if (!isCurrentAccountGrant(deps, account, tok.refreshToken)) return null
      if (process.platform !== 'win32' && (account.systemHome || !account.dir)) {
        const liveKc = await deps.readSystemKeychainToken().catch(() => null)
        if (liveKc?.refreshToken && liveKc.refreshToken !== tok.refreshToken) return null
      }
      if (refreshed?.access_token) {
        deps.persistRefreshedToken(account, { access_token: refreshed.access_token, expiryMs: refreshed.expiryMs, refresh_token: refreshed.refresh_token ?? tok.refreshToken }, tok.refreshToken)
        if (account.authRequired) deps.pool.clearAuthRequired(account.id)
        return refreshed.access_token
      }
    } catch (err: unknown) {
      if (!isCurrentAccountGrant(deps, account, tok.refreshToken)) return null
      const errMsg = String(err)
      if (shouldMarkAuthRequired(undefined, errMsg)) deps.pool.markAuthRequired(account.id, errMsg)
      if (typeof tok.expiryMs === 'number' && tok.expiryMs <= Date.now()) return null
    }
  }
  return typeof tok.expiryMs === 'number' && tok.expiryMs <= Date.now() ? null : tok.accessToken || null
}
