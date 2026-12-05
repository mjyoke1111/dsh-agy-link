import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { chmodSync } from 'node:fs'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { writeFileAtomicSync } from '../common/atomic-write.ts'
import { agyFetch } from './net.ts'
import { agyUserAgent } from '../domain/quota/identity.ts'

export const AGY_PUBLIC_CLIENT_ID = '1071006060591' + '-' + 'tmhssin2h21lcre235vtolojh4g403ep' + '.' + 'apps.googleusercontent.com'
export const AGY_PUBLIC_CLIENT_SECRET = 'GOCSPX' + '-' + 'K58FWR486LdL' + 'J1mLB8sXC4z6qDAf'
export const resolveClientCredentials = (): { clientId: string; clientSecret: string } => ({ clientId: process.env.AGY_CLIENT_ID || AGY_PUBLIC_CLIENT_ID, clientSecret: process.env.AGY_CLIENT_SECRET || AGY_PUBLIC_CLIENT_SECRET })
export const AGY_SCOPES: readonly string[] = [
  'https://www.googleapis.com/auth/cloud-platform', 'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile', 'https://www.googleapis.com/auth/cclog',
  'https://www.googleapis.com/auth/experimentsandconfigs',
]
export const OAUTH_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
export const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token'
export const OAUTH_USERINFO_URL = 'https://www.googleapis.com/oauth2/v1/userinfo'
export const OAUTH_CALLBACK_PORT = 51121
export const OAUTH_CALLBACK_PATH = '/oauth-callback'
export const OAUTH_REDIRECT_URI = `http://localhost:${OAUTH_CALLBACK_PORT}${OAUTH_CALLBACK_PATH}`
export const AGY_ENDPOINTS: readonly string[] = ['https://daily-cloudcode-pa.googleapis.com', 'https://daily-cloudcode-pa.sandbox.googleapis.com']

let runtimeAgyVersion: string | null = null
export const setRuntimeAgyVersion = (version: string | null): void => { runtimeAgyVersion = version }
export const getRuntimeAgyVersion = (): string | null => runtimeAgyVersion

export interface PkcePair { verifier: string; challenge: string }
export interface TokenSet { access_token: string; token_type?: string; refresh_token?: string; expiryMs?: number }
export interface CallbackResult { code: string; state: string }
export interface CallbackHandle { result: Promise<CallbackResult>; close(): Promise<void> }
interface TokenEndpointPayload { access_token?: string; token_type?: string; refresh_token?: string; expires_in?: number; error?: string | { message?: string; status?: string }; error_description?: string }

export function generatePkce(): PkcePair {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

export function buildAuthorizeUrl(challenge: string, state: string): string {
  const url = new URL(OAUTH_AUTHORIZE_URL)
  for (const [k, v] of Object.entries({ client_id: resolveClientCredentials().clientId, response_type: 'code', redirect_uri: OAUTH_REDIRECT_URI, scope: AGY_SCOPES.join(' '), code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent' })) url.searchParams.set(k, v)
  return url.toString()
}

async function postTokenForm(fields: Record<string, string>, proxyUrl?: string, accountScope?: string): Promise<TokenEndpointPayload> {
  const { clientId, clientSecret } = resolveClientCredentials()
  const res = await agyFetch(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': agyUserAgent(runtimeAgyVersion) },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...fields }).toString(),
  }, proxyUrl, accountScope)
  const payload = (await res.json().catch(() => ({}))) as TokenEndpointPayload
  if (!res.ok) {
    const code = typeof payload.error === 'string' ? payload.error : payload.error?.status
    const desc = payload.error_description ?? (typeof payload.error === 'object' ? payload.error?.message : undefined)
    throw new Error(`token endpoint ${res.status}: ${[code, desc].filter(Boolean).join(' — ') || 'unknown error'}`)
  }
  if (!payload.access_token) throw new Error('token endpoint returned no access_token')
  return payload
}

const toTokenSet = (p: TokenEndpointPayload, fb?: string): TokenSet => ({
  access_token: p.access_token as string, token_type: p.token_type ?? 'Bearer', refresh_token: p.refresh_token ?? fb,
  expiryMs: typeof p.expires_in === 'number' ? Date.now() + p.expires_in * 1000 : undefined,
})

export async function exchangeCode(code: string, verifier: string, proxyUrl?: string, accountScope?: string): Promise<TokenSet> {
  return toTokenSet(await postTokenForm({ grant_type: 'authorization_code', code: code.trim(), redirect_uri: OAUTH_REDIRECT_URI, code_verifier: verifier }, proxyUrl, accountScope))
}

export async function refreshTokens(refreshToken: string, proxyUrl?: string, accountScope?: string): Promise<TokenSet> {
  const req = () => postTokenForm({ grant_type: 'refresh_token', refresh_token: refreshToken }, proxyUrl, accountScope)
  try { return toTokenSet(await req(), refreshToken) }
  catch (e) {
    if (/invalid_grant/i.test(String(e))) { await new Promise((r) => setTimeout(r, 500)); return toTokenSet(await req(), refreshToken) }
    throw e
  }
}

export async function fetchUserInfo(accessToken: string, proxyUrl?: string, accountScope?: string): Promise<{ email?: string; name?: string } | null> {
  try {
    const res = await agyFetch(OAUTH_USERINFO_URL, { headers: { Authorization: `Bearer ${accessToken}`, 'User-Agent': agyUserAgent(runtimeAgyVersion) } }, proxyUrl, accountScope)
    return res.ok ? ((await res.json()) as { email?: string; name?: string }) : null
  } catch { return null }
}

export async function fetchUserEmail(accessToken: string, proxyUrl?: string, accountScope?: string): Promise<string | undefined> {
  const info = await fetchUserInfo(accessToken, proxyUrl, accountScope)
  return typeof info?.email === 'string' && info.email ? info.email : undefined
}

export function formatLocalIso(ms: number): string {
  const d = new Date(ms), pad = (n: number, w = 2): string => String(n).padStart(w, '0'), off = -d.getTimezoneOffset(), abs = Math.abs(off)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}${off >= 0 ? '+' : '-'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

export function buildAgyCredentialDoc(tokens: TokenSet, now = Date.now()): string {
  return JSON.stringify({
    token: { access_token: tokens.access_token, token_type: tokens.token_type ?? 'Bearer', ...(tokens.refresh_token ? { refresh_token: tokens.refresh_token } : {}), expiry: formatLocalIso(tokens.expiryMs ?? now + 3600_000) },
    auth_method: 'consumer',
  })
}

export function writeAgyTokenFile(homeDir: string, tokens: TokenSet): string {
  const file = join(homeDir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  writeFileAtomicSync(file, buildAgyCredentialDoc(tokens), 0o600)
  try { chmodSync(file, 0o600) } catch {}
  return file
}

const CALLBACK_SUCCESS_HTML = '<!doctype html><html><head><meta charset="utf-8"><title>Sign-in Successful</title></head><body style="font-family:system-ui;text-align:center;padding:3rem"><h2>✓ Authorization successful</h2><p>You can close this tab and return to DeepSeek Harness.</p></body></html>'
const HTML_ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function startCallbackListener(timeoutMs = 300_000): CallbackHandle {
  let resolveResult!: (v: CallbackResult) => void, rejectResult!: (e: Error) => void
  const result = new Promise<CallbackResult>((res, rej) => { resolveResult = res; rejectResult = rej })
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname !== OAUTH_CALLBACK_PATH) { res.writeHead(404); res.end('Not found'); return }
    const code = url.searchParams.get('code'), state = url.searchParams.get('state'), oauthError = url.searchParams.get('error')
    if (oauthError) {
      res.writeHead(400, { 'Content-Type': 'text/html', connection: 'close' })
      res.end(`<h2>Authorization failed: ${oauthError.replace(/[&<>"']/g, (ch) => HTML_ESC[ch] ?? ch)}</h2>`)
      clearTimeout(timeout); rejectResult(new Error(`oauth error: ${oauthError}`)); setTimeout(() => server.close(), 1500)
      return
    }
    if (!code || !state) { res.writeHead(400, { 'Content-Type': 'text/html' }); res.end('<h2>Missing code or state</h2>'); return }
    res.writeHead(200, { 'Content-Type': 'text/html', connection: 'close' })
    res.end(CALLBACK_SUCCESS_HTML)
    clearTimeout(timeout); resolveResult({ code, state }); setTimeout(() => server.close(), 1500)
  })
  server.on('error', (err: NodeJS.ErrnoException) => {
    clearTimeout(timeout)
    rejectResult(err.code === 'EADDRINUSE' ? new Error(`port ${OAUTH_CALLBACK_PORT} is busy`) : err)
  })
  server.listen(OAUTH_CALLBACK_PORT, '127.0.0.1')
  const timeout = setTimeout(() => { rejectResult(new Error('timed out waiting for the OAuth callback')); server.close() }, timeoutMs)
  timeout.unref?.()
  return {
    result,
    async close() {
      clearTimeout(timeout)
      if (server.listening) { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) }
    },
  }
}

export function openBrowser(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      if (process.platform === 'darwin') execFile('open', [url], (e) => resolve(!e))
      else if (process.platform === 'win32') {
        if (url.includes('"') || /[\r\n]/.test(url)) { resolve(false); return }
        execFile('cmd.exe', ['/d', '/s', '/c', `start "" "${url}"`], { windowsVerbatimArguments: true, windowsHide: true }, (e) => resolve(!e))
      } else execFile('xdg-open', [url], (e) => resolve(!e))
    } catch { resolve(false) }
  })
}

export function parsePastedCode(input: string): { code: string; state?: string } | null {
  const text = input.trim()
  if (!text) return null
  if (/^https?:\/\//i.test(text)) {
    try { const u = new URL(text), code = u.searchParams.get('code'); return code ? { code, state: u.searchParams.get('state') ?? undefined } : null }
    catch { return null }
  }
  return /^[\w\-/.%]+$/.test(text) && text.length >= 10 ? { code: text } : null
}
