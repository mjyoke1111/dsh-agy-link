import { constants, copyFileSync, readFileSync } from 'node:fs'
import { tryWriteFileAtomic } from '../../common/atomic-write.ts'
import { statSafe } from '../../common/fast-io.ts'
import { unwrapGoKeyringPayload } from '../../common/go-keyring.ts'

export function hasRefreshToken(raw: string): boolean {
  try {
    const doc = JSON.parse(unwrapGoKeyringPayload(raw)) as Record<string, unknown>
    const token = doc?.token && typeof doc.token === 'object' ? (doc.token as Record<string, unknown>) : doc
    const value = token?.refresh_token ?? token?.refreshToken
    return typeof value === 'string' && value.length > 0
  } catch { return false }
}

function sleepMs(ms: number): void {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch {
    const start = Date.now(); while (Date.now() - start < ms) {}
  }
}

export function readWithRetry(file: string): string | null {
  for (let attempt = 0; attempt < 5; attempt++) {
    try { return readFileSync(file, 'utf8') } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return null
      if (attempt < 4 && (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES')) { sleepMs(50); continue }
      return null
    }
  }
  return null
}

export function saveCredentialBackup(file: string, raw?: string): boolean {
  try {
    const content = raw ?? readWithRetry(file)
    return Boolean(content && hasRefreshToken(content) && tryWriteFileAtomic(file + '.bak', content, 0o600))
  } catch { return false }
}

export const updateCredentialBackup = (file: string, raw: string, _previousRaw?: string): boolean => saveCredentialBackup(file, raw)
export const withCredentialFileLock = <T>(_file: string, action: () => T): T => action()

export function readAccountCredential(file: string, log: (message: string) => void = () => {}): string | null {
  const current = readWithRetry(file)
  if (current !== null && hasRefreshToken(current)) {
    if (!statSafe(file + '.bak')) saveCredentialBackup(file, current)
    return current
  }
  const backupFile = file + '.bak'
  const backup = readWithRetry(backupFile)
  if (!backup || !hasRefreshToken(backup)) return current !== null && current.trim() ? current : null
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      if (current === null) copyFileSync(backupFile, file, constants.COPYFILE_EXCL)
      else copyFileSync(backupFile, file)
      log('[agy-link] restored missing or corrupted account credential from backup')
      return backup
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'EEXIST' && current === null) { const reRead = readWithRetry(file); if (reRead && hasRefreshToken(reRead)) return reRead }
      if (attempt < 2 && (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES')) { sleepMs(50); continue }
      break
    }
  }
  return backup
}
