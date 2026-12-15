import { createHash } from 'node:crypto'
import { lstat, mkdir, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicTmpPath } from '../common/atomic-write.ts'
import { stateDir } from '../common/config.ts'
import { sweepDir } from '../host/media.ts'

export const CONTEXT_FILE_TTL_MS = 86_400_000

export async function writeContextTransferFile(sessionKey: string, body: string): Promise<string | null> {
  const dir = join(stateDir(), 'context-transfer')
  const file = join(dir, createHash('sha256').update(JSON.stringify(sessionKey)).update(body).digest('hex') + '.md')
  const temp = atomicTmpPath(file) + '.md'
  try {
    await mkdir(dir, { recursive: true })
    await sweepDir(dir, CONTEXT_FILE_TTL_MS)
    if ((await lstat(file).catch(() => null))?.isFile()) {
      const now = new Date()
      try { await utimes(file, now, now) } catch { /* already valid */ }
      return file
    }
    await writeFile(temp, body, { flag: 'wx', mode: 0o400 })
    try {
      await rename(temp, file)
    } catch (error) {
      if (!(await lstat(file).catch(() => null))?.isFile()) throw error
      const now = new Date()
      try { await utimes(file, now, now) } catch { /* keep deterministic existing path */ }
      await rm(temp, { force: true }).catch(() => {})
    }
    return file
  } catch {
    await rm(temp, { force: true }).catch(() => {})
    return null
  }
}
