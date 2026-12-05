import type { AccountPoolData } from './pool-types.ts'

const ALLOWED_PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks4:', 'socks4a:', 'socks5:', 'socks5h:'])

export function validateProxyUrl(raw: string | undefined): string | null {
  if (raw === undefined) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/[\r\n\0]/.test(trimmed)) return 'proxyUrl contains control characters'
  let parsed: URL
  try { parsed = new URL(trimmed) } catch { return 'proxyUrl must be a valid URL (e.g. http://127.0.0.1:7890)' }
  if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol.toLowerCase())) return 'proxyUrl protocol must be http, https, socks4, or socks5'
  return parsed.hostname ? null : 'proxyUrl must include a hostname'
}

export function maskProxyUrl(raw: string | undefined): string | undefined {
  if (!raw || !raw.trim()) return raw
  try {
    const u = new URL(raw.trim())
    if (!u.username && !u.password) return raw
    return `${u.protocol}//${u.username ? `${u.username}:***@` : '***@'}${u.host}${u.pathname === '/' ? '' : u.pathname}${u.search}${u.hash}`
  } catch { return raw.replace(/:\/\/([^:@/\s]+):([^@/\s]+)@/g, '://$1:***@') }
}

export const maskPoolProxyCredentials = (data: AccountPoolData): AccountPoolData => ({
  ...data,
  ...(data.systemProxy ? { systemProxy: maskProxyUrl(data.systemProxy) } : {}),
  accounts: data.accounts.map((acc) => (acc.proxyUrl ? { ...acc, proxyUrl: maskProxyUrl(acc.proxyUrl) } : acc)),
})
