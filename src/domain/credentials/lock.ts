import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { statSafe } from '../../common/fast-io.ts'
import { AbortedWaitError, WaitTimeoutError } from './errors.ts'

export function isProcessAlive(pid: number | undefined | null): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (err: unknown) { return (err as NodeJS.ErrnoException)?.code === 'EPERM' }
}

export const SLOT_LOCK_NAME = '.credential-slot.lock'
export const SLOT_LOCK_STALE_MS = 45_000
export const slotLockFilePath = (baseDir: string): string => join(baseDir, SLOT_LOCK_NAME)

export interface SlotLockData { pid: number; acquiredAt: number; holder?: string; nonce?: string }

export async function acquireCrossProcessSlotLock(
  baseDir: string,
  options: { timeoutMs?: number; pollIntervalMs?: number; signal?: AbortSignal; log?: (msg: string) => void; holder?: string } = {},
): Promise<() => void> {
  const lockFile = slotLockFilePath(baseDir)
  const timeoutMs = options.timeoutMs ?? 15_000
  const pollMs = options.pollIntervalMs ?? 50
  const log = options.log ?? ((): void => {})
  const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0
  try { mkdirSync(baseDir, { recursive: true }) } catch {}

  for (;;) {
    if (options.signal?.aborted) throw new AbortedWaitError('aborted while waiting for cross-process slot lock')
    if (statSafe(lockFile)?.isFile()) {
      let isStale = false, staleSnapshot = ''
      try {
        staleSnapshot = readFileSync(lockFile, 'utf8')
        const parsed = JSON.parse(staleSnapshot) as SlotLockData
        if (typeof parsed.pid === 'number') {
          if (!isProcessAlive(parsed.pid)) {
            isStale = true; log(`[agy-link] removing stale slot lock from dead process ${parsed.pid} (instant self-heal)`)
          } else if (Date.now() - (parsed.acquiredAt || 0) > SLOT_LOCK_STALE_MS) {
            isStale = true; log(`[agy-link] removing stale slot lock exceeding ${SLOT_LOCK_STALE_MS}ms timeout`)
          }
        } else isStale = true
      } catch { isStale = true }

      if (isStale) {
        const staleTmp = `${lockFile}.stale.${process.pid}.${randomBytes(4).toString('hex')}`
        try {
          renameSync(lockFile, staleTmp)
          let movedContent = ''
          try { movedContent = readFileSync(staleTmp, 'utf8') } catch {}
          if (staleSnapshot !== '' && movedContent !== '' && movedContent !== staleSnapshot) {
            try { renameSync(staleTmp, lockFile) } catch {}
          } else {
            try { unlinkSync(staleTmp) } catch {}
          }
        } catch {}
      } else {
        if (deadline > 0 && Date.now() >= deadline) throw new WaitTimeoutError('timed out waiting for cross-process slot lock')
        await new Promise((r) => setTimeout(r, pollMs))
        continue
      }
    }

    try {
      const nonce = randomBytes(8).toString('hex')
      const payload: SlotLockData = { pid: process.pid, acquiredAt: Date.now(), ...(options.holder ? { holder: options.holder } : {}), nonce }
      writeFileSync(lockFile, JSON.stringify(payload), { flag: 'wx', encoding: 'utf8' })
      let released = false
      return () => {
        if (released) return
        released = true
        try {
          const parsed = JSON.parse(readFileSync(lockFile, 'utf8')) as SlotLockData
          if (parsed.pid === process.pid && (parsed.nonce === undefined || parsed.nonce === nonce)) unlinkSync(lockFile)
        } catch {}
      }
    } catch {}
    if (deadline > 0 && Date.now() >= deadline) throw new WaitTimeoutError('timed out waiting for cross-process slot lock')
    await new Promise((r) => setTimeout(r, pollMs))
  }
}
