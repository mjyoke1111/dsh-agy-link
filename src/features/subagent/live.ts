export const SUBAGENT_LIVE_WINDOW_MS = 10 * 60_000

export interface SubagentSnapshotItem {
  conversationId: string; role: string; typeName: string; state?: string
  running: boolean; lastAction: string; startedAt: number; lastAt: number
}
export interface SubagentSnapshot { total: number; running: number; items: SubagentSnapshotItem[] }
export interface SessionSubagentSnapshot extends SubagentSnapshot { session: string }
export interface SubagentTrackable { snapshot(): SubagentSnapshot }

const live = new Map<string, SubagentTrackable[]>()

export function attachSubagentTracker(sessionKey: string, tracker: SubagentTrackable): void {
  if (!sessionKey) return
  const list = live.get(sessionKey) ?? []
  if (!list.includes(tracker)) list.push(tracker)
  live.set(sessionKey, list)
}

export function detachSubagentTracker(sessionKey: string, tracker: SubagentTrackable): void {
  const list = sessionKey ? live.get(sessionKey) : undefined
  if (!list) return
  const next = list.filter((t) => t !== tracker)
  if (next.length === 0) live.delete(sessionKey)
  else live.set(sessionKey, next)
}

function mergeTrackerItems(trackers: Iterable<SubagentTrackable>): SubagentSnapshotItem[] {
  const byId = new Map<string, SubagentSnapshotItem>()
  for (const tr of trackers) {
    for (const item of tr.snapshot().items) {
      const prev = byId.get(item.conversationId)
      if (!prev || (item.running && !prev.running) || (item.running === prev.running && item.lastAt >= prev.lastAt)) {
        byId.set(item.conversationId, item)
      }
    }
  }
  return Array.from(byId.values())
}

export function snapshotSessionSubagents(session: string): SubagentSnapshotItem[] {
  const trackers = live.get(session)
  return trackers ? mergeTrackerItems(trackers) : []
}

export function snapshotSubagents(): SessionSubagentSnapshot[] {
  const out: SessionSubagentSnapshot[] = []
  for (const [session, trackers] of live) {
    const items = mergeTrackerItems(trackers)
    if (items.length > 0) out.push({ session, total: items.length, running: items.filter((i) => i.running).length, items })
  }
  return out
}
