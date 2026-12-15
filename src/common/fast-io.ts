import { closeSync, openSync, readFileSync, readSync, statSync, type Stats } from 'node:fs'

export interface StatMemoEntry<T> { mtimeMs: number; ctimeMs?: number; ino?: number; size: number; value: T }
const statMatches = <T>(hit: StatMemoEntry<T> | undefined, st: Stats): hit is StatMemoEntry<T> => Boolean(hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size && (hit.ino === undefined || hit.ino === st.ino) && (hit.ctimeMs === undefined || hit.ctimeMs === st.ctimeMs))
const MAX_CACHE = 256
const MAX_CACHED_BYTES = 512 * 1024
const jsonCache = new Map<string, StatMemoEntry<unknown>>()
const textCache = new Map<string, StatMemoEntry<string>>()

function setBounded<T>(cache: Map<string, StatMemoEntry<T>>, key: string, entry: StatMemoEntry<T>, max = MAX_CACHE): void {
  if (cache.size >= max && !cache.has(key)) {
    const first = cache.keys().next().value
    if (first !== undefined) cache.delete(first)
  }
  cache.set(key, entry)
}

export function statSafe(path: string): Stats | null {
  try { return statSync(path, { throwIfNoEntry: false }) ?? null } catch { return null }
}

export function readHeadBytes(path: string, maxBytes = 4096): string | null {
  let fd = -1
  try {
    fd = openSync(path, 'r')
    const buf = Buffer.allocUnsafe(maxBytes)
    const n = readSync(fd, buf, 0, maxBytes, 0)
    return buf.toString('utf8', 0, n)
  } catch { return null } finally { if (fd >= 0) try { closeSync(fd) } catch {} }
}

export function readTailDelta(path: string, fromOffset: number): { text: string; offset: number; size: number; mtimeMs: number } | null {
  const st = statSafe(path)
  if (!st || !st.isFile()) return null
  const start = fromOffset > st.size ? 0 : Math.max(0, fromOffset)
  if (start >= st.size) return { text: '', offset: st.size, size: st.size, mtimeMs: st.mtimeMs }
  const len = st.size - start
  let fd = -1
  try {
    fd = openSync(path, 'r')
    const buf = Buffer.allocUnsafe(len)
    const n = readSync(fd, buf, 0, len, start)
    return { text: buf.toString('utf8', 0, n), offset: start + n, size: st.size, mtimeMs: st.mtimeMs }
  } catch { return null } finally { if (fd >= 0) try { closeSync(fd) } catch {} }
}

export function memoByStat<T>(cache: Map<string, StatMemoEntry<T>>, key: string, path: string, load: (st: Stats) => T, max = MAX_CACHE): T | null {
  const st = statSafe(path)
  if (!st || !st.isFile()) { cache.delete(key); return null }
  const hit = cache.get(key)
  if (statMatches(hit, st)) return hit.value
  const value = load(st)
  setBounded(cache, key, { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino, size: st.size, value }, max)
  return value
}

export function readTextCached(path: string): string | null {
  const st = statSafe(path)
  if (!st || !st.isFile()) { textCache.delete(path); return null }
  if (st.size > MAX_CACHED_BYTES) {
    try { return readFileSync(path, 'utf8') } catch { return null }
  }
  const hit = textCache.get(path)
  if (statMatches(hit, st)) return hit.value
  try {
    const value = readFileSync(path, 'utf8')
    setBounded(textCache, path, { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino, size: st.size, value })
    return value
  } catch { return null }
}

export function readJsonCached<T>(path: string, fallback: T): T {
  const st = statSafe(path)
  if (!st || !st.isFile()) { jsonCache.delete(path); return fallback }
  const hit = jsonCache.get(path)
  if (statMatches(hit, st)) return hit.value as T
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as T
    if (st.size <= MAX_CACHED_BYTES) setBounded(jsonCache, path, { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino, size: st.size, value })
    return value
  } catch { return fallback }
}

export function clearFastIoCaches(): void { jsonCache.clear(); textCache.clear() }
