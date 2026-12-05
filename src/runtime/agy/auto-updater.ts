import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { statSafe } from '../../common/fast-io.ts'

export const UPDATE_CHECK_FAST_PATH_MS = 15 * 60_000

export interface PreemptFailure { path: string; error: string }
export interface PreemptResult { touched: string[]; failures: PreemptFailure[] }

const nonBlank = (v: string | undefined): string => (v ?? '').trim()

export function agyAppDataDir(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = nonBlank(env.ANTIGRAVITY_APP_DATA_DIR)
  if (explicit !== '') return explicit
  const geminiDir = nonBlank(env.GEMINI_CLI_HOME)
  if (geminiDir !== '') return join(geminiDir, 'antigravity-cli')
  let home = nonBlank(env.HOME) || nonBlank(env.USERPROFILE)
  if (home === '') try { home = homedir() } catch { home = '' }
  return home === '' ? null : join(home, '.gemini', 'antigravity-cli')
}

export function agyUpdateCheckPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const appData = agyAppDataDir(env)
  return appData === null ? [] : [join(appData, 'last_check.timestamp'), join(appData, 'updater', 'last_check.timestamp')]
}

export function preemptAgyAutoUpdate(env: NodeJS.ProcessEnv = process.env, now = Date.now()): PreemptResult {
  const result: PreemptResult = { touched: [], failures: [] }
  const seconds = Math.floor(now / 1000)
  for (const path of agyUpdateCheckPaths(env)) {
    try {
      mkdirSync(dirname(path), { recursive: true })
      if (statSafe(path) === null) writeFileSync(path, '')
      utimesSync(path, seconds, seconds)
      result.touched.push(path)
    } catch (err) {
      result.failures.push({ path, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return result
}

export function agyUpdateCheckAgeMs(env: NodeJS.ProcessEnv = process.env, now = Date.now()): number | null {
  let freshest: number | null = null
  for (const path of agyUpdateCheckPaths(env)) {
    const st = statSafe(path)
    if (st === null) continue
    const age = now - st.mtimeMs
    if (freshest === null || age < freshest) freshest = age
  }
  return freshest
}

export function describeAgyAutoUpdate(env: NodeJS.ProcessEnv = process.env, now = Date.now()): string {
  if (agyUpdateCheckPaths(env).length === 0) return 'unknown — no agy home directory in the spawn env'
  const age = agyUpdateCheckAgeMs(env, now)
  if (age === null) return 'armed — no agy update check recorded yet; the next spawn pre-empts it'
  const minutes = Math.max(0, Math.round(age / 60_000))
  return age < UPDATE_CHECK_FAST_PATH_MS
    ? `suppressed — last check ${minutes}m ago (agy fast path < 15m)`
    : `stale — last check ${minutes}m ago; the next spawn pre-empts it`
}
