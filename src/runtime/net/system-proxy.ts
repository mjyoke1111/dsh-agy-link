import { execFileSync } from 'node:child_process'

const withHttpScheme = (target: string): string => (/^https?:\/\//i.test(target) ? target : `http://${target}`)

export function parseWindowsProxyServer(raw: string): string {
  const s = raw.trim()
  if (!s) return ''
  if (!s.includes('=') && !s.includes(';')) return withHttpScheme(s)
  const parts = s.split(';').map((p) => p.trim()).filter(Boolean)
  const map = new Map<string, string>()
  for (const part of parts) {
    const eq = part.indexOf('=')
    if (eq !== -1) map.set(part.slice(0, eq).toLowerCase(), part.slice(eq + 1).trim())
  }
  const target = map.get('https') || map.get('http') || map.get('socks') || parts[0] || ''
  return target ? withHttpScheme(target) : ''
}

export function parseMacScutilProxy(raw: string): string | undefined {
  if (!raw.trim()) return undefined
  const dict: Record<string, string> = {}
  for (const line of raw.split('\n')) {
    const m = /^\s*([A-Za-z0-9_]+)\s*:\s*(.+)$/.exec(line)
    if (m?.[1] && m[2]) dict[m[1]] = m[2].trim()
  }
  if (dict.HTTPSEnable === '1' && dict.HTTPSProxy && dict.HTTPSPort) return `http://${dict.HTTPSProxy}:${dict.HTTPSPort}`
  if (dict.HTTPEnable === '1' && dict.HTTPProxy && dict.HTTPPort) return `http://${dict.HTTPProxy}:${dict.HTTPPort}`
  if (dict.SOCKSEnable === '1' && dict.SOCKSProxy && dict.SOCKSPort) return `socks5://${dict.SOCKSProxy}:${dict.SOCKSPort}`
  return undefined
}

let cachedProxy: { value: string | undefined; expiresAt: number } | null = null
export const invalidateProxyCache = (): void => { cachedProxy = null }

const execText = (file: string, args: readonly string[], timeout: number): string | null => {
  try { return execFileSync(file, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }) }
  catch { return null }
}

const gsettingsGet = (schema: string, key: string): string =>
  (execText('gsettings', ['get', schema, key], 1000) ?? '').trim().replace(/^'|'$/g, '')

export function detectSystemProxy(platform: NodeJS.Platform = process.platform): string | undefined {
  const now = Date.now()
  if (cachedProxy && cachedProxy.expiresAt > now) return cachedProxy.value
  const store = (val: string | undefined): string | undefined => { cachedProxy = { value: val, expiresAt: now + 300_000 }; return val }

  const envProxy = (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || process.env.ALL_PROXY || process.env.all_proxy)?.trim()
  if (envProxy) return store(envProxy)

  if (platform === 'win32') {
    const out = execText('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'], 2000)
    const enableHex = out ? /ProxyEnable\s+REG_DWORD\s+0x([0-9a-fA-F]+)/.exec(out)?.[1] : undefined
    const serverRaw = enableHex && parseInt(enableHex, 16) === 1 ? /ProxyServer\s+REG_SZ\s+(.+)/.exec(out!)?.[1]?.trim() : undefined
    const val = serverRaw ? parseWindowsProxyServer(serverRaw) : ''
    if (val) return store(val)
  } else if (platform === 'darwin') {
    const out = execText('scutil', ['--proxy'], 2000)
    const val = out ? parseMacScutilProxy(out) : undefined
    if (val) return store(val)
  } else if (platform === 'linux' && gsettingsGet('org.gnome.system.proxy', 'mode') === 'manual') {
    const host = gsettingsGet('org.gnome.system.proxy.https', 'host')
    const port = gsettingsGet('org.gnome.system.proxy.https', 'port')
    if (host && port && port !== '0') return store(`http://${host}:${port}`)
  }
  return store(undefined)
}
