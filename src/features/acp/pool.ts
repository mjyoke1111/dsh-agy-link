import { createHash } from 'node:crypto'
import type { ReadableRecordingLike } from '../../common/background-types.ts'
import type { PermissionMode } from '../../common/types.ts'
import { isWslUncPath } from '../../domain/credentials/docs.ts'
import { slotGuardStats } from '../../domain/credentials/guards.ts'
import { ActiveWorkGuard } from './active-work.ts'
import { AcpProcess, type AcpProcessOptions } from './client.ts'
import { ownedAcpLogDir } from './ownership.ts'
import { effectiveAcpIdleTtlMs, pickPoolCapacityVictim } from './pool-policy.ts'
import type { AcpDrainClosedInfo, AcpDrainExpiredInfo, AcpDrainSession, AcpPoolOptions, DrainingEntry, RetainedSession } from './pool-types.ts'
import type { AvailableCommand } from './protocol.ts'
import { realStrayDeps, StraySweeper, type StrayDeps } from './strays.ts'

export type { AcpDrainClosedInfo, AcpDrainExpiredInfo, AcpDrainSession, AcpPoolOptions } from './pool-types.ts'

type AcquireReq = {
  bin: string; cwd: string; env?: NodeJS.ProcessEnv; sessionKey?: string; accountId?: string; mode: PermissionMode
  sandbox: boolean; agent: string; addDirs?: readonly string[]; preemptAutoUpdate?: boolean
  expectedEmail?: string; expectedIsolated?: boolean; usesSharedSlot?: boolean; settingsTag?: string
}
const DEFAULT_DRAIN_MS = 10 * 60_000, GRACEFUL_EXIT_MS = 400

export class AcpSessionPool {
  private readonly procs = new Map<string, AcpProcess>()
  private readonly retainedSessions = new Map<string, RetainedSession>()
  private readonly draining = new Map<string, DrainingEntry>()
  private readonly maxProcesses: number; private readonly maxScopedProcesses: number; private readonly idleTtlMs: number
  private sweepTimer: NodeJS.Timeout | null = null; private readonly straySweeper: StraySweeper | null
  private readonly activeWork: ActiveWorkGuard
  private drainSeq = 0; private slotOverwriteDetectedCount = 0; private lastSlotRecoveryAt: number | null = null

  constructor(private readonly opts: AcpPoolOptions) {
    this.maxProcesses = opts.maxProcesses ?? 4
    this.maxScopedProcesses = opts.maxScopedProcesses ?? Math.max(4, this.maxProcesses)
    this.idleTtlMs = opts.idleTtlMs ?? 15 * 60_000
    const strays: StrayDeps | null = opts.strays === undefined ? (process.env.NODE_TEST_CONTEXT === undefined ? realStrayDeps() : null) : opts.strays
    this.straySweeper = strays === null ? null : new StraySweeper(strays, (m) => this.opts.log?.(m), { ownedLogDir: ownedAcpLogDir(), requireOwnership: this.reapStraysEnabled() })
    this.activeWork = new ActiveWorkGuard(strays, opts.isArchived, (m) => this.opts.log?.(m))
  }

  private reapStraysEnabled(): boolean { try { return this.opts.cfg().reapStrayAcp !== false } catch { return true } }
  private ensureSweepTimer(): void { if (this.sweepTimer === null) { this.sweepTimer = setInterval(() => this.evictIdle(), 60_000); this.sweepTimer.unref?.() } }
  private stopSweepTimerIfEmpty(): void {
    if (this.procs.size === 0 && this.draining.size === 0 && this.sweepTimer !== null) {
      clearInterval(this.sweepTimer); this.sweepTimer = null
      try { this.opts.onIdle?.() } catch { /* ignore */ }
    }
  }

  private keyFor(opts: { env?: NodeJS.ProcessEnv; sessionKey?: string; accountId?: string; mode: PermissionMode; sandbox: boolean; agent: string; settingsTag?: string; cwd?: string }): string {
    const scope = opts.env?.DSH_MCP_ROUTE, wsl = process.platform === 'win32' && isWslUncPath(opts.cwd) ? '|wsl' : ''
    const base = `${opts.accountId || 'primary'}|${opts.mode}|${opts.sandbox ? '1' : '0'}|${opts.agent}|${opts.settingsTag ?? ''}${wsl}`
    if (!scope) return base
    const sessionId = opts.sessionKey?.trim() || ''
    return base + (sessionId ? '|session:' + createHash('sha256').update(sessionId).digest('hex') : '|scope:' + createHash('sha256').update(scope).digest('hex'))
  }

  private drainBudgetMs(): number {
    try { const m = this.opts.cfg().backgroundWakeupTtlMinutes; return m > 0 ? m * 60_000 : DEFAULT_DRAIN_MS } catch { return DEFAULT_DRAIN_MS }
  }

  private drain(key: string, proc: AcpProcess, reason: string): void {
    const startedAt = Date.now(), id = `drain-${++this.drainSeq}`
    this.procs.delete(key)
    this.draining.set(id, { id, key, proc, startedAt, deadline: startedAt + this.drainBudgetMs(), reason, sessions: this.sessionsOn(proc) })
    proc.lastUsedAt = startedAt
    this.opts.log?.(`[acp-pool] draining ${key} (${reason}) — background work keeps running`)
  }

  acquireProcess(req: AcquireReq): AcpProcess {
    if (process.platform === 'win32' && req.usesSharedSlot === true) this.evictOtherAccounts(req.accountId)
    const key = this.keyFor(req), existing = this.procs.get(key)
    if (existing?.isAlive()) { existing.lastUsedAt = Date.now(); return existing }
    if (existing) this.procs.delete(key)
    while (this.procs.size >= this.maxProcesses) {
      const vk = pickPoolCapacityVictim(this.procs.entries(), {
        maxProcesses: this.maxProcesses, maxBridgedProcesses: this.maxScopedProcesses, size: this.procs.size,
        isRetained: (p) => this.hasProtectedSession(p), isBusy: (p) => this.activeWork.hasRecentWorkerChildren(p.pid),
      })
      const victim = vk !== null ? this.procs.get(vk) : undefined
      if (!vk || !victim) break
      this.procs.delete(vk)
      if (this.hasProtectedSession(victim) || victim.hasActivePrompt?.() === true || this.activeWork.hasLiveWorkerChildrenSync(victim.pid)) this.drain(vk, victim, 'capacity'); else this.closeProc(victim, false)
    }
    const procOpts: AcpProcessOptions = {
      bin: req.bin, cwd: req.cwd, permissionMode: req.mode, sandbox: req.sandbox,
      ...(req.env ? { env: req.env } : {}), ...(req.agent ? { agent: req.agent } : {}), ...(req.addDirs?.length ? { addDirs: req.addDirs } : {}),
      ...(req.preemptAutoUpdate !== undefined ? { preemptAutoUpdate: req.preemptAutoUpdate } : {}),
      ...(req.expectedEmail ? { expectedEmail: req.expectedEmail } : {}), ...(req.expectedIsolated === true ? { expectedIsolated: true } : {}),
      ...(this.opts.log ? { log: this.opts.log } : {}),
    }
    const proc = this.opts.createProcess ? this.opts.createProcess(procOpts) : new AcpProcess(procOpts)
    if (typeof (proc as { on?: unknown }).on === 'function') proc.on('idle', () => { this.closeFinishedDrains() })
    proc.once('exit', () => {
      this.activeWork.noteProcessExit(proc.pid)
      if (this.procs.get(key) === proc) this.procs.delete(key)
      for (const [id, e] of [...this.draining.entries()]) if (e.proc === proc) this.draining.delete(id)
      this.stopSweepTimerIfEmpty()
    })
    this.procs.set(key, proc); this.ensureSweepTimer()
    return proc
  }

  private closeProc(proc: AcpProcess, force: boolean): void {
    const graceful = !force && proc.isAlive() ? (proc as { closeGracefully?: (ms: number) => Promise<void> }).closeGracefully : undefined
    if (typeof graceful === 'function') { void graceful.call(proc, GRACEFUL_EXIT_MS).catch(() => { try { proc.close() } catch { /* ignore */ } }); return }
    proc.close()
  }

  async warmSpare(req: AcquireReq): Promise<boolean> {
    if (this.procs.get(this.keyFor(req))?.isAlive()) return true
    try { const proc = this.acquireProcess(req); await proc.ensureInitialized(); return proc.isAlive() } catch { return false }
  }

  private evictMatching(match: (key: string) => boolean, reason: string): number {
    let evicted = 0
    for (const [k, p] of [...this.procs.entries()]) {
      if (!match(k)) continue
      if (this.hasProtectedSession(p) || p.hasActivePrompt?.() === true || this.activeWork.hasLiveWorkerChildrenSync(p.pid)) this.drain(k, p, reason); else { this.procs.delete(k); this.closeProc(p, false) }
      evicted++
    }
    if (evicted > 0) this.ensureSweepTimer()
    return evicted
  }

  evictOtherAccounts(keepAccountId?: string): number { const pfx = `${keepAccountId || 'primary'}|`; return this.evictMatching((k) => !k.startsWith(pfx), 'account-switch') }

  evictAccount(accountId?: string, force = false): number {
    const pfx = `${accountId || 'primary'}|`
    if (!force) return this.evictMatching((k) => k.startsWith(pfx), 'reauth')
    let evicted = 0
    for (const [k, p] of [...this.procs.entries()]) if (k.startsWith(pfx)) { this.procs.delete(k); this.closeProc(p, true); evicted++ }
    for (const [id, e] of [...this.draining.entries()]) if (e.key.startsWith(pfx)) { this.draining.delete(id); this.closeProc(e.proc, true); evicted++ }
    this.stopSweepTimerIfEmpty(); return evicted
  }

  retainSession(acpSessionId: string, sessionKey = ''): () => void {
    if (!acpSessionId) return () => {}
    const cur = this.retainedSessions.get(acpSessionId)
    if (cur) { cur.count += 1; if (sessionKey && !cur.sessionKey) cur.sessionKey = sessionKey }
    else this.retainedSessions.set(acpSessionId, { acpSessionId, sessionKey, count: 1 })
    let released = false
    return () => {
      if (released) return; released = true
      const live = this.retainedSessions.get(acpSessionId)
      if (live) { if (live.count <= 1) this.retainedSessions.delete(acpSessionId); else live.count -= 1 }
      this.closeFinishedDrains()
    }
  }

  noteAttemptSettled(sid: string, sessionKey: string, rec: ReadableRecordingLike, accountHome?: string, now = Date.now()): void { this.activeWork.noteAttemptSettled(sid, sessionKey, rec, accountHome, now) }
  isSessionProtected(acpSessionId: string, now = Date.now()): boolean { return this.retainedSessions.has(acpSessionId) || this.activeWork.isSessionProtected(acpSessionId, now) }
  hasBackgroundWorkFor(acpSessionId: string, proc?: Pick<AcpProcess, 'pid'>, now = Date.now()): boolean {
    return this.retainedSessions.has(acpSessionId) || this.activeWork.hasLiveBackgroundWork(acpSessionId, now) || this.activeWork.hasRecentWorkerChildren(proc?.pid)
  }
  hasLiveWorkerChildren(proc: Pick<AcpProcess, 'pid'>): boolean | Promise<boolean> { return this.activeWork.hasLiveWorkerChildren(proc.pid) }
  hasActiveWorkForSession(sessionKey: string, now = Date.now()): boolean { return this.activeWork.hasProtectedDshSession(sessionKey, now) }
  noteSlotOverwrite(): void { this.slotOverwriteDetectedCount += 1 }
  noteSlotRecovery(at = Date.now()): void { this.lastSlotRecoveryAt = at }

  private hasProtectedSession(proc: AcpProcess, now = Date.now()): boolean {
    if (this.retainedSessions.size > 0 && typeof (proc as unknown as { hasOpenSession?: (sid: string) => boolean }).hasOpenSession === 'function') {
      for (const sid of this.retainedSessions.keys()) if (proc.hasOpenSession(sid)) return true
    }
    return this.activeWork.hasProtectedSession(proc, now)
  }

  private sessionsOn(proc: AcpProcess): AcpDrainSession[] {
    const out: AcpDrainSession[] = []
    if (typeof (proc as unknown as { hasOpenSession?: unknown }).hasOpenSession === 'function') for (const [sid, info] of this.retainedSessions) if (proc.hasOpenSession(sid)) out.push({ acpSessionId: sid, sessionKey: info.sessionKey })
    return out
  }

  private fireDrainClosed(keys: readonly string[], targets: readonly AcpDrainSession[], reason: string, expired: boolean): void {
    try { this.opts.onDrainClosed?.({ keys, sessions: targets.map((t) => t.acpSessionId), targets, reason, expired }) } catch { /* ignore */ }
  }

  private closeFinishedDrains(now = Date.now()): number {
    let closed = 0
    for (const [id, e] of [...this.draining.entries()]) {
      if (!e.proc.isAlive()) { this.draining.delete(id); continue }
      if (!this.hasProtectedSession(e.proc, now) && e.proc.hasActivePrompt?.() !== true && !this.activeWork.hasRecentWorkerChildren(e.proc.pid)) {
        this.draining.delete(id); this.closeProc(e.proc, false)
        this.opts.log?.(`[acp-pool] closed drained ${e.key} — no background work left`)
        this.fireDrainClosed([e.key], e.sessions, e.reason, false); closed++
      } else if (now >= e.deadline) {
        this.draining.delete(id); this.closeProc(e.proc, true)
        this.opts.log?.(`[acp-pool] drained ${e.key} hit its ${Math.round((now - e.startedAt) / 1000)}s budget — force-closed`)
        try { this.opts.onDrainExpired?.({ keys: [e.key], sessions: e.sessions.map((t) => t.acpSessionId), targets: e.sessions, reason: e.reason }) } catch { /* ignore */ }
        this.fireDrainClosed([e.key], e.sessions, e.reason, true); closed++
      }
    }
    this.stopSweepTimerIfEmpty(); return closed
  }

  private trackedPids(): Set<number> {
    const out = new Set<number>()
    for (const p of this.procs.values()) if (p.pid != null) out.add(p.pid)
    for (const e of this.draining.values()) if (e.proc.pid != null) out.add(e.proc.pid)
    return out
  }

  private shouldEvict(p: AcpProcess, now: number): boolean {
    if (p.isBusy || p.hasActivePrompt?.() === true) { p.lastUsedAt = now; return false }
    return now - p.lastUsedAt > effectiveAcpIdleTtlMs(this.idleTtlMs, this.opts.cfg().agyIdleKillMs) && !this.hasProtectedSession(p, now)
  }

  evictIdle(now = Date.now()): number {
    let evicted = 0
    const candidates: Array<[string, AcpProcess]> = []
    for (const [k, p] of [...this.procs.entries()]) {
      if (!p.isAlive()) { this.procs.delete(k); this.closeProc(p, false); evicted++; continue }
      if (this.shouldEvict(p, now)) candidates.push([k, p])
    }
    const DRAIN_PFX = '__drain__:'
    for (const [id, e] of [...this.draining.entries()]) {
      if (e.proc.isAlive() && now < e.deadline && !this.hasProtectedSession(e.proc, now) && e.proc.hasActivePrompt?.() !== true && this.activeWork.hasRecentWorkerChildren(e.proc.pid)) {
        candidates.push([DRAIN_PFX + id, e.proc])
      }
    }
    evicted += this.activeWork.reconcileIdleCandidates(candidates, now, {
      canEvict: (k, p, ts) => {
        if (k.startsWith(DRAIN_PFX)) {
          const e = this.draining.get(k.slice(DRAIN_PFX.length))
          return Boolean(e && e.proc === p && p.isAlive() && !this.hasProtectedSession(p, ts) && p.hasActivePrompt?.() !== true)
        }
        return this.procs.get(k) === p && p.isAlive() && this.shouldEvict(p, ts)
      },
      evict: (k, p, ts) => {
        if (k.startsWith(DRAIN_PFX)) {
          const id = k.slice(DRAIN_PFX.length), e = this.draining.get(id)
          if (!e) return
          this.draining.delete(id); this.closeProc(e.proc, false)
          this.opts.log?.(`[acp-pool] closed drained ${e.key} — no background work left`)
          this.fireDrainClosed([e.key], e.sessions, e.reason, false); this.stopSweepTimerIfEmpty()
          return
        }
        this.opts.log?.(`[acp-pool] evicting idle pid=${p.pid} after ${Math.floor((ts - p.lastUsedAt) / 1_000)}s`)
        this.procs.delete(k); this.closeProc(p, false); this.stopSweepTimerIfEmpty()
      },
    })
    evicted += this.closeFinishedDrains(now) + (this.straySweeper?.reap(now, () => this.trackedPids()) ?? 0)
    this.stopSweepTimerIfEmpty(); return evicted
  }

  retireProcess(proc: AcpProcess, reason = 'retire'): void {
    if (proc.isAlive() && (proc.hasActivePrompt?.() === true || this.hasProtectedSession(proc) || this.activeWork.hasLiveWorkerChildrenSync(proc.pid))) {
      for (const e of this.draining.values()) if (e.proc === proc) return
      let procKey = 'retired'
      for (const [k, p] of this.procs) if (p === proc) { procKey = k; break }
      this.drain(procKey, proc, reason); this.ensureSweepTimer(); return
    }
    this.discardProcess(proc)
  }

  discardProcess(proc: AcpProcess): void {
    for (const [k, p] of [...this.procs.entries()]) if (p === proc) this.procs.delete(k)
    for (const [id, e] of [...this.draining.entries()]) if (e.proc === proc) this.draining.delete(id)
    this.closeProc(proc, true); this.stopSweepTimerIfEmpty()
  }

  status(): {
    activeProcesses: number; sessions: number; keys: readonly string[]; drainingProcesses: number; drainingKeys: readonly string[]
    strayProcesses: number; strayPids: readonly number[]; reapedStrays: number; slotOverwriteDetectedCount: number
    lastSlotRecoveryAt: number | null; availableCommands?: readonly AvailableCommand[]
  } {
    let sessions = 0; const keys: string[] = [], cmdMap = new Map<string, AvailableCommand>()
    for (const [k, p] of this.procs) {
      if (!p.isAlive()) continue
      sessions += p.sessionCount; keys.push(k)
      for (const c of p.advertisedCommands ?? []) cmdMap.set(c.name, c)
    }
    const drainingKeys = [...this.draining.values()].map((e) => e.key)
    const strayPids = this.straySweeper?.observe(Date.now(), () => this.trackedPids(), this.procs.size === 0 && this.draining.size === 0) ?? []
    const guards = slotGuardStats()
    return {
      activeProcesses: keys.length, sessions, keys, drainingProcesses: drainingKeys.length, drainingKeys,
      strayProcesses: strayPids.length, strayPids: [...strayPids], reapedStrays: this.straySweeper?.reapedTotal() ?? 0,
      slotOverwriteDetectedCount: Math.max(this.slotOverwriteDetectedCount, guards.overwriteDetected),
      lastSlotRecoveryAt: Math.max(this.lastSlotRecoveryAt ?? 0, guards.lastRecoveryAt ?? 0) || null,
      availableCommands: [...cmdMap.values()],
    }
  }

  dispose(): void {
    this.straySweeper?.dispose(); this.activeWork.dispose()
    if (this.sweepTimer) { clearInterval(this.sweepTimer); this.sweepTimer = null }
    for (const p of this.procs.values()) p.close(); this.procs.clear()
    for (const e of this.draining.values()) e.proc.close(); this.draining.clear()
  }
}
