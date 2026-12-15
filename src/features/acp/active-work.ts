import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ReadableRecordingLike } from '../../common/background-types.ts'
import { memoByStat, readJsonCached, readTailDelta, statSafe, type StatMemoEntry } from '../../common/fast-io.ts'
import { findBrainDir } from '../../runtime/agy/db/paths.ts'
import type { ProcessRow } from '../../runtime/agy/process-table.ts'
import { listSubagentStates, taskIdFromMessage, TERMINAL_LOG_RE } from '../background/brain-poll.ts'
import { extractAttemptBackgroundSignals, type ExtractedBackgroundSignals } from '../background/schedule-parse.ts'
import type { StrayDeps } from './strays.ts'

const MCP_INFRA_PATTERNS: readonly RegExp[] = [
  /(?:^|[\s"'/\\])(?:mcp-sanitize|bridge)\.mjs(?:["'\s]|$)/i, /(?:^|\s)--mcp(?:\s|=|$)/i, /modelcontextprotocol/i,
  /(?:^|[\s"'/\\])(?:[\w@.-]*[-_/])?(?:mcp|mcp-server|server-mcp)(?:\.(?:mjs|cjs|js|ts|py|exe))?(?:["'\s/\\]|$)/i,
]
const SERVER_RESTART_RE = /stopped due to server restart/i
const TASK_ID_ONLY_RE = /^task-\d+$/i
const TASK_LOG_FILE_RE = /^(task-\d+)\.log$/i
const ONE_SHOT_GRACE_MS = 30_000, UNTRACKED_BG_GRACE_MS = 10 * 60_000, KEEP_ALIVE_LOG_THROTTLE_MS = 10 * 60_000
const MAX_TRACKED_SESSIONS = 512, SESSION_PRUNE_THRESHOLD = 64
const taskLogDoneCache = new Map<string, StatMemoEntry<boolean>>()

export const isMcpInfrastructureChild = (commandLine: string): boolean => !commandLine.trim() || MCP_INFRA_PATTERNS.some((re) => re.test(commandLine.trim()))

export const findActiveWorkerChildren = (rows: readonly ProcessRow[], rootPid: number): ProcessRow[] =>
  !Number.isInteger(rootPid) || rootPid <= 0 ? [] : rows.filter((r) => r.pid > 0 && r.pid !== rootPid && r.parentPid === rootPid && !isMcpInfrastructureChild(r.commandLine))

export const describeWorkerChildren = (children: readonly ProcessRow[]): string =>
  children.slice(0, 3).map((c) => `${c.pid}:${c.commandLine.trim().slice(0, 48)}`).join(', ')

export function hasAliveSubagentInBrain(brainDir: string): boolean {
  for (const state of listSubagentStates(brainDir).values()) if (!state || state === 'SUBAGENT_STATE_ALIVE') return true
  return false
}

export function taskHasCompletedInBrain(brainDir: string, taskId: string): boolean {
  const want = taskId.trim().toLowerCase()
  if (!want) return false
  const logPath = join(brainDir, '.system_generated', 'tasks', `${want}.log`)
  if (memoByStat(taskLogDoneCache, logPath, logPath, (st) => {
    if (st.size === 0) return false
    const delta = readTailDelta(logPath, Math.max(0, st.size - 8192))
    return delta !== null && TERMINAL_LOG_RE.test(delta.text.length <= 4096 ? delta.text : delta.text.slice(-4096))
  })) return true
  const msgBase = join(brainDir, '.system_generated', 'messages')
  for (const dir of [msgBase, join(msgBase, 'undelivered')]) {
    try {
      for (const file of readdirSync(dir)) {
        if (!file.endsWith('.json')) continue
        const parsed = readJsonCached<unknown>(join(dir, file), null)
        if (parsed === null) continue
        if (taskIdFromMessage(parsed)?.toLowerCase() === want) return true
        const content = typeof parsed === 'object' ? (parsed as { content?: unknown }).content : undefined
        if (typeof content === 'string' && content.toLowerCase().includes(want) && SERVER_RESTART_RE.test(content)) return true
      }
    } catch { /* ignore */ }
  }
  return false
}

export function listActiveTasksInBrain(brainDir: string, sinceMs?: number): string[] {
  const tasksDir = join(brainDir, '.system_generated', 'tasks'), active: string[] = []
  try {
    for (const file of readdirSync(tasksDir)) {
      const m = TASK_LOG_FILE_RE.exec(file)
      if (!m) continue
      const taskId = m[1]!.toLowerCase()
      if (sinceMs !== undefined) {
        const st = statSafe(join(tasksDir, file))
        if (!st?.isFile() || st.mtimeMs < sinceMs) continue
      }
      if (!taskHasCompletedInBrain(brainDir, taskId)) active.push(taskId)
    }
  } catch { /* ignore */ }
  return active
}

export interface PersistentSessionEntry { acpSessionId: string; sessionKey: string; brainDir: string | null; crons: Set<string>; detachedTasks: Set<string>; oneShotUntil: number; liveBgUntil: number }
export interface IdleCandidateProc { pid: number | null; lastUsedAt: number; isAlive(): boolean; isBusy?: boolean; hasActivePrompt?: () => boolean; hasOpenSession?: (sid: string) => boolean }
export interface IdleEvictCallbacks<P extends IdleCandidateProc> {
  canEvict: (key: string, proc: P, now: number) => boolean; evict: (key: string, proc: P, now: number) => void
  onKeepAlive?: (key: string, proc: P, workers: readonly ProcessRow[], now: number) => void
}

export class ActiveWorkGuard {
  private readonly sessions = new Map<string, PersistentSessionEntry>()
  private readonly lastKeepLogAt = new Map<number, number>()
  private lastKnownWorkerPids = new Set<number>()
  private probeInFlight: Promise<void> | null = null
  private disposed = false

  constructor(private readonly deps: StrayDeps | null, private readonly isArchived?: (sessionKey: string) => boolean, private readonly log?: (msg: string) => void) {}

  dispose(): void { this.disposed = true; this.sessions.clear(); this.lastKeepLogAt.clear(); this.lastKnownWorkerPids.clear() }
  clearSession(acpSessionId: string): void { if (acpSessionId) this.sessions.delete(acpSessionId) }
  noteProcessExit(pid: number | null | undefined): void { if (pid != null) { this.lastKnownWorkerPids.delete(pid); this.lastKeepLogAt.delete(pid) }; if (this.sessions.size > SESSION_PRUNE_THRESHOLD) this.pruneExpired() }
  pruneExpired(now = Date.now()): number { let n = 0; for (const [sid, e] of [...this.sessions.entries()]) if (!this.isEntryActive(e, now)) { this.sessions.delete(sid); n++ }; while (this.sessions.size > MAX_TRACKED_SESSIONS) { const oldest = this.sessions.keys().next().value; if (oldest === undefined) break; this.sessions.delete(oldest); n++ }; return n }
  hasRecentWorkerChildren(pid: number | null | undefined): boolean { return pid != null && this.lastKnownWorkerPids.has(pid) }

  hasLiveWorkerChildrenSync(pid: number | null | undefined): boolean {
    if (this.disposed || pid == null || !Number.isInteger(pid) || pid <= 0) return false
    if (this.deps === null || this.deps.listAsync !== undefined) return this.lastKnownWorkerPids.has(pid)
    const rows = this.deps.list()
    if (rows.length === 0) return this.lastKnownWorkerPids.has(pid)
    const workers = findActiveWorkerChildren(rows, pid)
    if (workers.length > 0) { this.lastKnownWorkerPids.add(pid); return true }
    this.lastKnownWorkerPids.delete(pid)
    return false
  }

  hasLiveWorkerChildren(pid: number | null | undefined): boolean | Promise<boolean> {
    if (this.disposed || pid == null || !Number.isInteger(pid) || pid <= 0) return false
    if (this.deps === null) return this.lastKnownWorkerPids.has(pid)
    const checkRows = (rows: readonly ProcessRow[]): boolean => {
      if (this.disposed) return false
      if (rows.length === 0) return this.lastKnownWorkerPids.has(pid)
      const workers = findActiveWorkerChildren(rows, pid)
      if (workers.length > 0) { this.lastKnownWorkerPids.add(pid); return true }
      this.lastKnownWorkerPids.delete(pid)
      return false
    }
    if (this.deps.listAsync === undefined) return checkRows(this.deps.list())
    return this.deps.listAsync().then(checkRows, () => this.lastKnownWorkerPids.has(pid))
  }

  noteAttemptSettled(acpSessionId: string, sessionKey: string, recording: ReadableRecordingLike, accountHome?: string, now = Date.now()): void {
    if (!this.disposed && acpSessionId) {
      this.recordSignals({
        acpSessionId, sessionKey, brainDir: findBrainDir(acpSessionId, accountHome),
        signals: extractAttemptBackgroundSignals(recording, now), now, turnStartedAt: recording.eventTimestampAt?.(0) ?? now,
      })
    }
  }

  recordSignals(opts: { acpSessionId: string; sessionKey: string; brainDir?: string | null; signals: ExtractedBackgroundSignals; now?: number; turnStartedAt?: number }): void {
    const { acpSessionId, sessionKey, signals } = opts, now = opts.now ?? Date.now()
    if (this.disposed || !acpSessionId) return
    const killed = new Set(signals.killedTaskIds.map((k) => k.toLowerCase()))
    let entry = this.sessions.get(acpSessionId)
    if (entry) for (const tok of killed) { entry.crons.delete(tok); entry.detachedTasks.delete(tok) }
    const bgWithIds = signals.backgroundTools.filter((t) => t.taskId !== undefined)
    const hasUntaggedBg = signals.backgroundTools.some((t) => t.taskId === undefined)
    const maxOneShotDelay = signals.schedules.reduce((m, s) => Math.max(m, s.delayMs), 0)
    const brainDir = opts.brainDir ?? entry?.brainDir ?? null
    const brainTasks = brainDir !== null
      ? listActiveTasksInBrain(brainDir, hasUntaggedBg ? undefined : (opts.turnStartedAt ?? now) - 2_000).filter((id) => !killed.has(id))
      : []
    const needsUntrackedGrace = hasUntaggedBg && brainTasks.length === 0
    if (!entry && signals.recurringCrons.length === 0 && bgWithIds.length === 0 && brainTasks.length === 0 && !needsUntrackedGrace && maxOneShotDelay === 0 && !(brainDir !== null && hasAliveSubagentInBrain(brainDir))) return
    if (!entry) { entry = { acpSessionId, sessionKey, brainDir, crons: new Set(), detachedTasks: new Set(), oneShotUntil: 0, liveBgUntil: 0 }; this.sessions.set(acpSessionId, entry) }
    else { if (sessionKey) entry.sessionKey = sessionKey; if (brainDir !== null) entry.brainDir = brainDir }
    for (const c of signals.recurringCrons) entry.crons.add((c.taskId ?? c.stepKey).toLowerCase())
    for (const t of bgWithIds) entry.detachedTasks.add(t.taskId!.toLowerCase())
    for (const id of brainTasks) entry.detachedTasks.add(id)
    if (needsUntrackedGrace) entry.liveBgUntil = Math.max(entry.liveBgUntil, now + UNTRACKED_BG_GRACE_MS)
    if (maxOneShotDelay > 0) entry.oneShotUntil = Math.max(entry.oneShotUntil, now + maxOneShotDelay + ONE_SHOT_GRACE_MS)
    if (!this.isEntryActive(entry, now)) this.sessions.delete(acpSessionId)
    else if (this.sessions.size > SESSION_PRUNE_THRESHOLD) this.pruneExpired(now)
  }

  private refreshEntry(entry: PersistentSessionEntry): boolean {
    if (entry.sessionKey && this.isArchived?.(entry.sessionKey) === true) return false
    if (entry.brainDir !== null) {
      for (const id of [...entry.detachedTasks]) if (taskHasCompletedInBrain(entry.brainDir, id)) entry.detachedTasks.delete(id)
      for (const id of [...entry.crons]) if (TASK_ID_ONLY_RE.test(id) && taskHasCompletedInBrain(entry.brainDir, id)) entry.crons.delete(id)
    }
    return true
  }

  private entryHasBackgroundWork(entry: PersistentSessionEntry, now: number): boolean {
    if (entry.brainDir !== null && hasAliveSubagentInBrain(entry.brainDir)) return true
    return entry.crons.size > 0 || entry.detachedTasks.size > 0 || entry.liveBgUntil > now
  }

  private isEntryActive(entry: PersistentSessionEntry, now: number): boolean {
    if (!this.refreshEntry(entry)) return false
    return this.entryHasBackgroundWork(entry, now) || entry.oneShotUntil > now
  }

  hasLiveBackgroundWork(acpSessionId: string, now = Date.now()): boolean {
    const entry = this.sessions.get(acpSessionId)
    if (!entry) return false
    if (!this.refreshEntry(entry)) { this.sessions.delete(acpSessionId); return false }
    const hasBg = this.entryHasBackgroundWork(entry, now)
    if (!hasBg && entry.oneShotUntil <= now) this.sessions.delete(acpSessionId)
    return hasBg
  }

  private hasActiveMatching(now: number, match: (sid: string, entry: PersistentSessionEntry) => boolean): boolean {
    for (const [sid, entry] of [...this.sessions.entries()]) {
      if (!match(sid, entry)) continue
      if (this.isEntryActive(entry, now)) return true
      this.sessions.delete(sid)
    }
    return false
  }

  isSessionProtected(acpSessionId: string, now = Date.now()): boolean {
    const entry = this.sessions.get(acpSessionId)
    if (!entry) return false
    if (this.isEntryActive(entry, now)) return true
    this.sessions.delete(acpSessionId)
    return false
  }

  hasProtectedSession(proc: IdleCandidateProc, now = Date.now()): boolean {
    return this.sessions.size > 0 && typeof proc.hasOpenSession === 'function' && this.hasActiveMatching(now, (sid) => proc.hasOpenSession!(sid))
  }

  hasProtectedDshSession(sessionKey: string, now = Date.now()): boolean {
    return Boolean(sessionKey) && this.hasActiveMatching(now, (_, e) => e.sessionKey === sessionKey)
  }

  reconcileIdleCandidates<P extends IdleCandidateProc>(candidates: readonly [string, P][], now: number, cb: IdleEvictCallbacks<P>): number {
    if (candidates.length === 0) return 0
    if (this.deps === null) {
      let evicted = 0
      for (const [k, p] of candidates) if (cb.canEvict(k, p, now)) { cb.evict(k, p, now); evicted++ }
      return evicted
    }
    if (this.deps.listAsync === undefined) return this.applyRows(candidates, this.deps.list(), now, cb)
    if (this.probeInFlight !== null) return 0
    const listAsync = this.deps.listAsync
    this.probeInFlight = (async () => {
      try { const rows = await listAsync(); if (!this.disposed) this.applyRows(candidates, rows, Date.now(), cb) } catch { /* retry next sweep */ }
      finally { this.probeInFlight = null }
    })()
    return 0
  }

  private applyRows<P extends IdleCandidateProc>(candidates: readonly [string, P][], rows: readonly ProcessRow[], now: number, cb: IdleEvictCallbacks<P>): number {
    let evicted = 0
    for (const [k, p] of candidates) {
      if (!cb.canEvict(k, p, now)) continue
      const pid = p.pid
      if (pid !== null && pid > 0) {
        if (rows.length === 0 && this.lastKnownWorkerPids.has(pid)) { p.lastUsedAt = now; continue }
        const workers = findActiveWorkerChildren(rows, pid)
        if (workers.length > 0) {
          this.lastKnownWorkerPids.add(pid); p.lastUsedAt = now
          if (now - (this.lastKeepLogAt.get(pid) ?? 0) >= KEEP_ALIVE_LOG_THROTTLE_MS) {
            this.lastKeepLogAt.set(pid, now)
            this.log?.(`[acp-pool] keeping pid=${pid} alive — active child process(es): ${describeWorkerChildren(workers)}`)
          }
          cb.onKeepAlive?.(k, p, workers, now)
          continue
        }
        this.lastKnownWorkerPids.delete(pid)
      }
      cb.evict(k, p, now); evicted++
    }
    return evicted
  }
}
