export interface StoredToken { accessToken?: string; refreshToken?: string; expiryMs?: number }

function parseExpiryMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e11 ? value * 1000 : value
  if (typeof value === 'string') { const ms = Date.parse(value); return Number.isNaN(ms) ? undefined : ms }
  return undefined
}

const stringField = (obj: Record<string, unknown>, ...keys: string[]): string | undefined => {
  for (const k of keys) { const v = obj[k]; if (typeof v === 'string' && v) return v }
  return undefined
}

export function normalizeStoredToken(raw: Record<string, unknown>): StoredToken | null {
  const source: Record<string, unknown> = raw.token && typeof raw.token === 'object' && !Array.isArray(raw.token) ? (raw.token as Record<string, unknown>) : raw
  const accessToken = stringField(source, 'access_token', 'accessToken')
  if (!accessToken) return null
  const refreshToken = stringField(source, 'refresh_token', 'refreshToken') ?? (source === raw ? undefined : stringField(raw, 'refresh_token', 'refreshToken'))
  const expiryMs = parseExpiryMs(source.expiry) ?? parseExpiryMs(source.expiresAt) ?? parseExpiryMs(source.expires_in ? Date.now() / 1000 + Number(source.expires_in) : undefined) ?? parseExpiryMs(raw.expiry)
  return { accessToken, refreshToken, expiryMs }
}

export function sameCredentialGrant(a: StoredToken | null | undefined, b: StoredToken | null | undefined): boolean {
  const fp = (t: StoredToken | null | undefined): string | null => (t?.refreshToken ? 'r:' + t.refreshToken : t?.accessToken ? 'a:' + t.accessToken : null)
  const fa = fp(a)
  return fa !== null && fa === fp(b)
}

export const staggerJitterMs = (baseMs = 2000, maxJitterMs = 1500): number => baseMs + Math.floor(Math.random() * maxJitterMs)
export const AGY_UA_MIN_VERSION = '1.3.0'
const AGY_UA_FALLBACK_VERSION = '1.5.10'

function semverAtLeast(candidate: string | null | undefined, floor: string): boolean {
  const a = candidate?.match(/^(\d+)\.(\d+)\.(\d+)$/), b = floor.match(/^(\d+)\.(\d+)\.(\d+)$/)
  if (!a || !b) return false
  for (let i = 1; i <= 3; i++) { const x = Number(a[i]), y = Number(b[i]); if (x !== y) return x > y }
  return true
}

export function agyUserAgent(version?: string | null): string {
  const os = process.platform === 'win32' ? 'windows' : process.platform
  const arch = process.arch === 'x64' ? 'amd64' : process.arch
  return `antigravity/cli/${semverAtLeast(version, AGY_UA_MIN_VERSION) ? version! : AGY_UA_FALLBACK_VERSION} (aidev_client; os_type=${os}; arch=${arch}; auth_method=consumer)`
}
