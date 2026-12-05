import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { macFileAuthOnly } from '../../common/config.ts'
import { statSafe } from '../../common/fast-io.ts'
import { GO_KEYRING_PREFIX, unwrapGoKeyringPayload } from '../../common/go-keyring.ts'

export { GO_KEYRING_PREFIX, unwrapGoKeyringPayload }

const findLoginKeychain = (home: string): string | undefined =>
  ['login.keychain-db', 'login.keychain'].map((f) => join(home, 'Library', 'Keychains', f)).find((p) => statSafe(p) !== null)

export function writeSystemKeyringRaw(rawJson: string, userHome: string = homedir()): boolean {
  if (macFileAuthOnly() || process.env.NODE_TEST_CONTEXT !== undefined) return false
  const encoded = GO_KEYRING_PREFIX + Buffer.from(rawJson, 'utf8').toString('base64')
  if (process.platform === 'darwin') {
    try {
      const targetKc = findLoginKeychain(userHome)
      const args = ['add-generic-password', '-U', '-s', 'gemini', '-a', 'antigravity', '-w', encoded, ...(targetKc ? [targetKc] : [])]
      execFileSync('security', args, { stdio: 'ignore', timeout: 5_000 })
      return true
    } catch { return false }
  }
  if (process.platform === 'linux') {
    try {
      return spawnSync('secret-tool', ['store', '--label=gemini', 'service', 'gemini', 'username', 'antigravity'],
        { input: encoded, encoding: 'utf8', stdio: ['pipe', 'ignore', 'ignore'], timeout: 5_000 }).status === 0
    } catch { return false }
  }
  return false
}

export function ensureIsolatedKeychain(
  dir: string,
  platform: string = process.platform,
  run: (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => unknown = (f, a, env) =>
    execFileSync(f, a, { stdio: 'ignore', env, timeout: 10_000 }),
): boolean {
  if (platform !== 'darwin' || macFileAuthOnly() || dir === '') return false
  const kc = join(dir, 'Library', 'Keychains', 'login.keychain-db')
  if (statSafe(kc) !== null) return false
  try {
    const env = { ...process.env, HOME: dir }
    mkdirSync(join(dir, 'Library', 'Keychains'), { recursive: true })
    run('security', ['create-keychain', '-p', '', kc], env)
    run('security', ['set-keychain-settings', kc], env)
    return true
  } catch { return false }
}

export function purgeStaleIsolatedKeychain(
  dir: string,
  platform: string = process.platform,
  run: (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => unknown = (f, a, env) =>
    execFileSync(f, a, { stdio: 'ignore', env, timeout: 5_000 }),
): boolean {
  if (platform !== 'darwin' || macFileAuthOnly() || dir === '') return false
  const kc = join(dir, 'Library', 'Keychains', 'login.keychain-db')
  if (statSafe(kc) === null) return false
  const env = { ...process.env, HOME: dir }
  try { run('security', ['set-keychain-settings', kc], env); return false } catch (err) {
    const e = err as { code?: string; killed?: boolean; signal?: string } | null
    if (e?.code === 'ETIMEDOUT' || e?.killed === true || e?.signal === 'SIGTERM' || /timed?\s*out/i.test(String(err))) return false
    try { run('security', ['delete-keychain', kc], env) } catch {}
    try { rmSync(kc, { force: true }) } catch {}
    return true
  }
}

export function repairMacSystemKeychain(
  userHome: string = homedir(),
  platform: string = process.platform,
  run: (file: string, args: readonly string[], env?: NodeJS.ProcessEnv) => string = (f, a, env) =>
    execFileSync(f, a, { encoding: 'utf8', env: env ?? process.env, timeout: 5_000 }),
): boolean {
  if (platform !== 'darwin' || macFileAuthOnly() || !userHome) return false
  const realKc = findLoginKeychain(userHome)
  if (!realKc) return false
  const isIsolated = (p: string) => /[\\/]\.dsh[\\/]agy-accounts[\\/]/i.test(p)
  const env = { ...process.env, HOME: userHome }
  let repaired = false
  for (const cmd of ['default-keychain', 'login-keychain']) {
    try {
      const cur = run('security', [cmd], env).trim().replace(/^"|"$/g, '')
      if (isIsolated(cur)) { run('security', [cmd, '-s', realKc], env); repaired = true }
    } catch {}
  }
  try {
    const entries = run('security', ['list-keychains', '-d', 'user'], env).split('\n').map((l) => l.trim().replace(/^"|"$/g, '')).filter(Boolean)
    if (entries.some(isIsolated) || !entries.includes(realKc)) {
      const cleaned = entries.filter((p) => !isIsolated(p))
      if (!cleaned.includes(realKc)) cleaned.unshift(realKc)
      const sysKc = '/Library/Keychains/System.keychain'
      if (!cleaned.includes(sysKc) && statSafe(sysKc) !== null) cleaned.push(sysKc)
      run('security', ['list-keychains', '-d', 'user', '-s', ...cleaned], env)
      repaired = true
    }
  } catch {}
  return repaired
}
