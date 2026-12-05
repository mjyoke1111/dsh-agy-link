import { isSafeConversationId, setAgyDbDir } from './paths.ts'
import { isBackingOff, loadAgyDbData, resetReaderState } from './reader.ts'
import { MAX_CACHE_AGE_MS, type AgyDbCache } from './schema.ts'

const MAX_CACHE_CONVS = 8
const caches = new Map<string, AgyDbCache>()
const inFlightLoads = new Map<string, Promise<void>>()
const cacheKeyFor = (conversationId: string, accountHome?: string): string => `${conversationId}|${accountHome ?? ''}`

function getFreshCache(key: string, now: number): AgyDbCache | undefined {
  const entry = caches.get(key)
  if (!entry || !entry.loaded) return undefined
  if (now - entry.cacheTime >= MAX_CACHE_AGE_MS) { caches.delete(key); return undefined }
  caches.delete(key); caches.set(key, entry)
  return entry
}

async function loadCached(conversationId: string, stepIndex: number, accountHome?: string): Promise<AgyDbCache | undefined> {
  const now = Date.now()
  const key = cacheKeyFor(conversationId, accountHome)
  if (isBackingOff(now)) return caches.get(key)
  const existing = getFreshCache(key, now)
  const sinceIdx = existing && existing.maxSeenIdx >= 0
    ? (stepIndex <= existing.maxSeenIdx ? Math.max(0, stepIndex) : existing.maxSeenIdx + 1) : 0
  const flightKey = `${key}|${sinceIdx}`
  const running = inFlightLoads.get(flightKey)
  if (running !== undefined) { await running; return caches.get(key) }

  const job = (async () => {
    const data = await loadAgyDbData(conversationId, accountHome, sinceIdx)
    const target: AgyDbCache = existing && sinceIdx > 0 ? existing : {
      conversationId, steps: new Map(), thoughts: new Map(), results: new Map(),
      checkedSteps: new Set(), maxSeenIdx: -1, cacheTime: now, loaded: true,
    }
    for (const [k, v] of data.steps) target.steps.set(k, v)
    for (const [k, v] of data.thoughts) target.thoughts.set(k, v)
    for (const [k, v] of data.results) target.results.set(k, v)
    for (const k of data.seenSteps) target.checkedSteps.add(k)
    if (data.maxSeenIdx > target.maxSeenIdx) target.maxSeenIdx = data.maxSeenIdx
    target.cacheTime = Date.now(); target.loaded = true
    caches.delete(key); caches.set(key, target)
    while (caches.size > MAX_CACHE_CONVS) {
      const oldest = caches.keys().next()
      if (oldest.done) break
      caches.delete(oldest.value)
    }
  })().finally(() => { if (inFlightLoads.get(flightKey) === job) inFlightLoads.delete(flightKey) })
  inFlightLoads.set(flightKey, job)
  await job
  return caches.get(key)
}

async function readField<T>(
  conversationId: string, stepIndex: number, accountHome: string | undefined, pick: (c: AgyDbCache) => Map<number, T>,
): Promise<T | null> {
  if (!isSafeConversationId(conversationId)) return null
  const now = Date.now()
  const entry = getFreshCache(cacheKeyFor(conversationId, accountHome), now)
  if (entry) {
    const cached = pick(entry).get(stepIndex)
    if (cached !== undefined) return cached
    if (entry.checkedSteps.has(stepIndex) && now - entry.cacheTime < 500) return null
  }
  const updated = await loadCached(conversationId, stepIndex, accountHome)
  return updated ? (pick(updated).get(stepIndex) ?? null) : null
}

export const readFullToolArgs = (conversationId: string, stepIndex: number, accountHome?: string) =>
  readField(conversationId, stepIndex, accountHome, (c) => c.steps)
export const readFullToolResult = (conversationId: string, stepIndex: number, accountHome?: string) =>
  readField(conversationId, stepIndex, accountHome, (c) => c.results)
export const readStepThoughts = (conversationId: string, stepIndex: number, accountHome?: string) =>
  readField(conversationId, stepIndex, accountHome, (c) => c.thoughts)

export function clearAgyDbCache(): void { caches.clear(); inFlightLoads.clear(); resetReaderState() }
export function __setAgyDbDirForTest(dir: string): void { setAgyDbDir(dir); clearAgyDbCache() }
