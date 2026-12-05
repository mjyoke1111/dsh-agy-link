import { pidAlive } from './process-table.ts'

export const DEFAULT_AGY_REAPER_INTERVAL_MS = 120_000
export const DEFAULT_REQUEST_DONE_GRACE_MS = 5_000

export interface TrackedAgyProcess {
  pid: number; startedAt: number; lastActivityAt: number; requestDone: boolean; idleKillMs: number; kill: () => void
}

export const trackedAgyProcesses = new Map<number, TrackedAgyProcess>()
export { pidAlive as isPidAlive }
let reaperTimer: ReturnType<typeof setInterval> | null = null

export function trackAgyProcess(entry: { pid: number; idleKillMs?: number; kill: () => void; now?: number; startReaper?: boolean }): void {
  if (!Number.isInteger(entry.pid) || entry.pid <= 0) return
  const now = entry.now ?? Date.now()
  trackedAgyProcesses.set(entry.pid, {
    pid: entry.pid, startedAt: now, lastActivityAt: now, requestDone: false,
    idleKillMs: Math.max(0, entry.idleKillMs ?? 1_200_000), kill: entry.kill,
  })
  if (entry.startReaper !== false) ensureAgyReaper()
}

export function touchAgyProcess(pid: number | undefined, now = Date.now()): void {
  const item = pid !== undefined ? trackedAgyProcesses.get(pid) : undefined
  if (item) item.lastActivityAt = now
}

export function markRequestDone(pid: number | undefined, now = Date.now()): void {
  const item = pid !== undefined ? trackedAgyProcesses.get(pid) : undefined
  if (item) { item.requestDone = true; item.lastActivityAt = now }
}

export function untrackAgyProcess(pid: number | undefined): void {
  if (pid !== undefined) trackedAgyProcesses.delete(pid)
}

export function sweepTrackedAgyProcesses(
  now = Date.now(),
  opts?: { doneGraceMs?: number; alive?: (pid: number) => boolean },
): number {
  const doneGraceMs = Math.max(0, opts?.doneGraceMs ?? DEFAULT_REQUEST_DONE_GRACE_MS)
  const alive = opts?.alive ?? pidAlive
  let killed = 0
  for (const [pid, item] of [...trackedAgyProcesses.entries()]) {
    if (!alive(pid)) { trackedAgyProcesses.delete(pid); continue }
    const idleForMs = now - item.lastActivityAt
    if (!(item.requestDone && idleForMs > doneGraceMs) && !(item.idleKillMs > 0 && idleForMs > item.idleKillMs)) continue
    trackedAgyProcesses.delete(pid)
    try { item.kill(); killed++ } catch {}
  }
  return killed
}

export function ensureAgyReaper(intervalMs = DEFAULT_AGY_REAPER_INTERVAL_MS): void {
  if (reaperTimer !== null) return
  reaperTimer = setInterval(() => sweepTrackedAgyProcesses(), Math.max(1_000, intervalMs))
  reaperTimer.unref?.()
}

export function stopAgyReaper(): void {
  if (reaperTimer === null) return
  clearInterval(reaperTimer)
  reaperTimer = null
}
