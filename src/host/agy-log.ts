// Per-run agy CLI/ACP log offset snapshots and bounded tail delta readers via fast-io.
import { readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readTailDelta, statSafe } from '../common/fast-io.ts'
import type { ManagedAccount } from '../common/pool-types.ts'

export type AgyLogSnapshot = ReadonlyMap<string, number> | ReadonlySet<string>
const MAX_LOG_BYTES = 256 * 1024, MAX_LOG_FILES = 3

export const agyHomeDirFor = (account: ManagedAccount | undefined): string => account?.systemHome || !account?.dir ? homedir() : account.dir
export const agyLogDir = (homeDir: string): string => join(homeDir, '.gemini', 'antigravity-cli', 'log')
export const logSize = (file: string | null | undefined): number => (file ? (statSafe(file)?.size ?? 0) : 0)

export function snapshotAgyLogs(homeDir: string): Map<string, number> {
  const dir = agyLogDir(homeDir), out = new Map<string, number>()
  try {
    for (const f of readdirSync(dir)) {
      if (f.startsWith('cli-') && f.endsWith('.log')) out.set(f, statSafe(join(dir, f))?.size ?? 0)
    }
  } catch { /* missing log dir */ }
  return out
}

function readFileTailFromOffset(filePath: string, offset: number, maxBytes: number): string {
  const st = statSafe(filePath)
  if (!st?.isFile() || st.size <= offset || maxBytes <= 0) return ''
  return readTailDelta(filePath, Math.max(offset, st.size - maxBytes))?.text ?? ''
}

export const readLogSlice = (file: string | null | undefined, offset: number): string =>
  file ? readFileTailFromOffset(file, Math.max(0, offset), MAX_LOG_BYTES) : ''

export function readAgyRunLogText(homeDir: string, before: AgyLogSnapshot): string {
  const dir = agyLogDir(homeDir)
  let names: string[]
  try { names = readdirSync(dir) } catch { return '' }
  const isSet = before instanceof Set
  const entries: Array<{ f: string; m: number; offset: number }> = []
  for (const f of names) {
    if (!f.startsWith('cli-') || !f.endsWith('.log')) continue
    const st = statSafe(join(dir, f))
    if (!st) continue
    if (isSet) {
      if (!(before as ReadonlySet<string>).has(f)) entries.push({ f, m: st.mtimeMs, offset: 0 })
    } else {
      const prevSize = (before as ReadonlyMap<string, number>).get(f)
      if (prevSize === undefined) entries.push({ f, m: st.mtimeMs, offset: 0 })
      else if (st.size > prevSize) entries.push({ f, m: st.mtimeMs, offset: prevSize })
    }
  }
  entries.sort((a, b) => b.m - a.m)
  const parts: string[] = []
  let budget = MAX_LOG_BYTES
  for (const entry of entries.slice(0, MAX_LOG_FILES)) {
    if (budget <= 0) break
    const slice = readFileTailFromOffset(join(dir, entry.f), entry.offset, budget)
    if (slice) { parts.push(slice); budget -= Buffer.byteLength(slice, 'utf8') }
  }
  return parts.join('\n')
}
