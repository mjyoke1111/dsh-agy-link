import { homedir } from 'node:os'
import { join } from 'node:path'

const IS_WIN = process.platform === 'win32'
export const AGY_SSH_ISOLATION_VALUE = '127.0.0.1 0 127.0.0.1 0'
export const LOOPBACK_NO_PROXY = ['127.0.0.1', 'localhost', '::1'] as const

export const linuxDbusDisabledEnv = (dir: string): { DBUS_SESSION_BUS_ADDRESS: string } =>
  ({ DBUS_SESSION_BUS_ADDRESS: 'unix:path=' + join(dir, '.no-dbus-session') })

export function supportsSshIsolation(agyVersion?: string | null): boolean {
  const m = agyVersion?.trim().match(/^v?(\d+)\.(\d+)/)
  if (!m) return false
  const major = Number(m[1])
  return major > 1 || (major === 1 && Number(m[2]) >= 5)
}

export function isolatedHomeEnv(dir: string): Record<string, string> {
  const geminiDir = join(dir, '.gemini')
  const env: Record<string, string> = {
    HOME: dir,
    GEMINI_CLI_HOME: geminiDir,
    ANTIGRAVITY_GEMINI_DIR: geminiDir,
    ANTIGRAVITY_APP_DATA_DIR: join(geminiDir, 'antigravity-cli'),
    DSH_STATE_DIR: process.env.DSH_STATE_DIR || join(homedir(), '.dsh'),
    SSH_CONNECTION: AGY_SSH_ISOLATION_VALUE,
  }
  if (IS_WIN) {
    env.USERPROFILE = dir
    const m = /^([A-Za-z]:)(.*)$/.exec(dir)
    if (m) { env.HOMEDRIVE = m[1]!; env.HOMEPATH = m[2]! }
  } else if (process.platform === 'linux') {
    Object.assign(env, linuxDbusDisabledEnv(dir))
  }
  return env
}

export function ensureLoopbackNoProxy(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const current = (env.NO_PROXY ?? env.no_proxy ?? '').trim()
  const entries = current === '' ? [] : current.split(',').map((s) => s.trim()).filter(Boolean)
  const lower = new Set(entries.map((e) => e.toLowerCase()))
  let changed = current === ''
  for (const host of LOOPBACK_NO_PROXY) if (!lower.has(host)) { entries.push(host); changed = true }
  if (!changed) return env
  const merged = entries.join(',')
  env.NO_PROXY = merged
  env.no_proxy = merged
  return env
}

const PROXY_CASE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['HTTP_PROXY', 'http_proxy'], ['HTTPS_PROXY', 'https_proxy'], ['ALL_PROXY', 'all_proxy'], ['NO_PROXY', 'no_proxy'],
]

export function foldProxyEnvCase(env: NodeJS.ProcessEnv, platform: string = process.platform): NodeJS.ProcessEnv {
  if (platform !== 'win32') return env
  for (const [upper, lower] of PROXY_CASE_PAIRS) {
    const value = ((typeof env[upper] === 'string' ? env[upper] : typeof env[lower] === 'string' ? env[lower] : '') ?? '').trim()
    delete env[upper]; delete env[lower]
    if (value !== '') env[upper] = value
  }
  return env
}

export function proxyEnvFor(proxyUrl: string | undefined | null): Record<string, string> {
  const url = proxyUrl?.trim()
  return url ? { ALL_PROXY: url, HTTPS_PROXY: url, HTTP_PROXY: url, all_proxy: url, https_proxy: url, http_proxy: url } : {}
}

export function withAgyQuietEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...env,
    AGY_CLI_DISABLE_AUTO_UPDATE: env.AGY_CLI_DISABLE_AUTO_UPDATE ?? '1',
    AGY_CLI_INTERACTIVE_HEADLESS: env.AGY_CLI_INTERACTIVE_HEADLESS ?? '1',
    AGY_CLI_NONINTERACTIVE_HEADLESS: env.AGY_CLI_NONINTERACTIVE_HEADLESS ?? '1',
    BROWSER: env.BROWSER ?? 'none',
    CI: env.CI ?? '1',
  }
}

export const nodeScriptEnv = <T extends object>(env: T): T & { ELECTRON_RUN_AS_NODE: string } =>
  ({ ...env, ELECTRON_RUN_AS_NODE: '1' })
