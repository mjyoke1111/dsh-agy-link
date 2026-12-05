import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

let seq = 0
export const atomicTmpPath = (file: string): string => `${file}.${process.pid}.${(seq++).toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`

export function writeFileAtomicSync(file: string, data: string | Uint8Array, mode = 0o600): void {
  const tmp = atomicTmpPath(file)
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(tmp, data, typeof data === 'string' ? { encoding: 'utf8', mode } : { mode })
    renameSync(tmp, file)
  } catch (err) {
    try { unlinkSync(tmp) } catch {}
    throw err
  }
}

export async function writeFileAtomic(file: string, data: string | Uint8Array, mode = 0o600): Promise<void> {
  const tmp = atomicTmpPath(file)
  try {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(tmp, data, typeof data === 'string' ? { encoding: 'utf8', mode } : { mode })
    await rename(tmp, file)
  } catch (err) {
    try { await unlink(tmp) } catch {}
    throw err
  }
}

export function tryWriteFileAtomic(file: string, data: string, mode = 0o600): boolean {
  try { writeFileAtomicSync(file, data, mode); return true } catch { return false }
}
