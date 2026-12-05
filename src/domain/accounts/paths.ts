import { randomBytes } from 'node:crypto'
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

function sleepBrief(ms: number): void {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch { const until = Date.now() + ms; while (Date.now() < until) {} }
}

export function writeJsonAtomic(file: string, body: string): void {
  const tmp = join(dirname(file), '.' + basename(file) + '.' + process.pid + '.' + randomBytes(6).toString('hex') + '.tmp')
  writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
  JSON.parse(readFileSync(tmp, 'utf8'))
  let lastErr: unknown
  for (let attempt = 0; attempt < 5; attempt++) {
    try { renameSync(tmp, file); return } catch (e) {
      lastErr = e
      const code = (e as NodeJS.ErrnoException)?.code
      if (attempt < 4 && (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES')) { sleepBrief(25 * (attempt + 1)); continue }
      break
    }
  }
  try { unlinkSync(tmp) } catch {}
  throw lastErr
}

export function defaultPoolDir(home?: string): string {
  if (home === undefined && process.env.DSH_STATE_DIR) return join(process.env.DSH_STATE_DIR, 'agy-accounts')
  const effectiveHome = home ?? homedir()
  const idx = effectiveHome.replace(/\\/g, '/').indexOf('/.dsh/agy-accounts/')
  return join(idx !== -1 ? effectiveHome.slice(0, idx) : effectiveHome, '.dsh', 'agy-accounts')
}
