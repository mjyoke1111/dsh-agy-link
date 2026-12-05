import { getJson } from '../api.ts'
import { isScrollActive, onScrollIdle } from '../scroll-guard.ts'
import type { ToolSeatEntry, ToolSeatsResponse } from './types.ts'

const runs = new Map<string, Record<string, ToolSeatEntry>>()
const fetchedAt = new Map<string, number>()
const inFlight = new Set<string>()
const listeners = new Set<() => void>()
const runListeners = new Map<string, Set<() => void>>()
const pendingScrollRuns = new Set<string>()
let unbindScrollIdle: (() => void) | null = null
const REFETCH_MS = 3000
const EMPTY_REFETCH_MS = 30_000
const MAX_CACHED_RUNS = 16

function emit(run: string): void {
  for (const fn of [...listeners]) fn()
  const scoped = runListeners.get(run)
  if (scoped) for (const fn of [...scoped]) fn()
}

function scheduleScrollFlush(run: string): void {
  if (pendingScrollRuns.size >= MAX_CACHED_RUNS && !pendingScrollRuns.has(run)) {
    const oldest = pendingScrollRuns.values().next().value
    if (oldest !== undefined) pendingScrollRuns.delete(oldest)
  }
  pendingScrollRuns.add(run)
  if (unbindScrollIdle !== null) return
  unbindScrollIdle = onScrollIdle(() => {
    const u = unbindScrollIdle; unbindScrollIdle = null; u?.()
    const batch = [...pendingScrollRuns]; pendingScrollRuns.clear()
    for (const r of batch) if (runListeners.size === 0 || (runListeners.get(r)?.size ?? 0) > 0) fetchRun(r)
  })
}

function fetchRun(run: string): void {
  if (!run || inFlight.has(run)) return
  if (isScrollActive()) { scheduleScrollFlush(run); return }
  inFlight.add(run)
  void (async () => {
    try {
      const res = await getJson<ToolSeatsResponse>(`/plugins/agy-link/tool-seats?run=${encodeURIComponent(run)}`)
      if (res?.disabled === true) { runs.set(run, {}); fetchedAt.set(run, Number.MAX_SAFE_INTEGER); emit(run); return }
      if (res?.seats !== undefined) {
        runs.set(run, res.seats); fetchedAt.set(run, Date.now())
        while (runs.size > MAX_CACHED_RUNS) {
          const oldest = runs.keys().next().value
          if (oldest === undefined) break
          runs.delete(oldest); fetchedAt.delete(oldest)
        }
        emit(run)
      }
    } catch {} finally { inFlight.delete(run) }
  })()
}

export function toolSeatFor(run: string, step: number): ToolSeatEntry | undefined {
  if (!run || step < 0) return undefined
  const table = runs.get(run)
  const entry = table?.[String(step)]
  if (entry !== undefined) return entry
  if (table === undefined) { fetchRun(run); return undefined }
  const ttl = Object.keys(table).length === 0 ? EMPTY_REFETCH_MS : REFETCH_MS
  if (Date.now() - (fetchedAt.get(run) ?? 0) > ttl) fetchRun(run)
  return undefined
}

export function subscribeToolSeats(listener: () => void, run?: string): () => void {
  if (run) {
    let set = runListeners.get(run)
    if (!set) { set = new Set(); runListeners.set(run, set) }
    set.add(listener)
    return () => { set!.delete(listener); if (set!.size === 0) runListeners.delete(run) }
  }
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function resetToolSeatsClientForTests(): void {
  runs.clear(); fetchedAt.clear(); inFlight.clear(); listeners.clear(); runListeners.clear(); pendingScrollRuns.clear()
  unbindScrollIdle?.(); unbindScrollIdle = null
}
