import { readProcessTable, readProcessTableAsync, terminatePid, type ProcessRow } from '../../runtime/agy/process-table.ts'
import { isOwnedAcpCommandLine } from './ownership.ts'

const ACP_INVOCATION = /(?:^|[\s"'/\\])agy(?:\.exe)?["']?\s+acp(?:\s|"|$)/i
export const STRAY_SCAN_OBSERVE_MS = 15_000
export const isAcpCommandLine = (commandLine: string): boolean => ACP_INVOCATION.test(commandLine)

export interface StrayScanInput { parentPid: number; trackedPids: ReadonlySet<number>; ownedLogDir?: string; requireOwnership?: boolean }
export interface StrayDeps { list: () => readonly ProcessRow[]; listAsync?: () => Promise<readonly ProcessRow[]>; kill: (pid: number) => void }
export interface ReapStrayResult { strays: number[]; killed: number[] }

export function selectStrayAcpProcesses(rows: readonly ProcessRow[], input: StrayScanInput): number[] {
  const requireOwnership = input.requireOwnership !== false
  return rows.filter((r) => r.pid > 0 && r.pid !== input.parentPid && r.parentPid === input.parentPid && !input.trackedPids.has(r.pid) && isAcpCommandLine(r.commandLine) && (!requireOwnership || isOwnedAcpCommandLine(r.commandLine, input.ownedLogDir))).map((r) => r.pid)
}

export function collectDescendants(rows: readonly ProcessRow[], rootPid: number): number[] {
  const childrenOf = new Map<number, number[]>()
  for (const r of rows) if (r.pid > 0 && r.parentPid > 0) { const list = childrenOf.get(r.parentPid); if (list) list.push(r.pid); else childrenOf.set(r.parentPid, [r.pid]) }
  const out: number[] = [], seen = new Set<number>([rootPid]), queue = [rootPid]
  for (let qi = 0; qi < queue.length; qi++) {
    for (const child of childrenOf.get(queue[qi]!) ?? []) if (!seen.has(child)) { seen.add(child); out.push(child); queue.push(child) }
  }
  return out
}

export const realStrayDeps = (): StrayDeps => ({ list: () => readProcessTable(2_000), listAsync: () => readProcessTableAsync(2_000), kill: (pid) => { terminatePid(pid) } })

function reapWithRows(deps: StrayDeps, rows: readonly ProcessRow[], input: StrayScanInput, kill: boolean): ReapStrayResult {
  const strays = selectStrayAcpProcesses(rows, input)
  if (strays.length === 0 || !kill) return { strays, killed: [] }
  const killed: number[] = []
  for (const stray of strays) {
    for (const child of collectDescendants(rows, stray).reverse()) { deps.kill(child); killed.push(child) }
    deps.kill(stray); killed.push(stray)
  }
  return { strays, killed }
}

export const reapStrayAcpProcesses = (deps: StrayDeps, input: StrayScanInput, options: { kill?: boolean } = {}): ReapStrayResult =>
  reapWithRows(deps, deps.list(), input, options.kill !== false)

export async function reapStrayAcpProcessesAsync(deps: StrayDeps, input: () => StrayScanInput, options: { kill?: boolean; canKill?: () => boolean } = {}): Promise<ReapStrayResult> {
  const rows = await (deps.listAsync ?? (async () => deps.list()))()
  return reapWithRows(deps, rows, input(), options.kill !== false && (options.canKill?.() ?? true))
}

export class StraySweeper {
  private observed: readonly number[] = []; private scanAt = 0; private inFlight: Promise<void> | null = null
  private reaped = 0; private disposed = false

  constructor(private readonly deps: StrayDeps, private readonly log: (msg: string) => void, private readonly ownership: { ownedLogDir?: string; requireOwnership?: boolean } = {}) {}

  lastObserved(): readonly number[] { return this.observed }
  reapedTotal(): number { return this.reaped }
  dispose(): void { this.disposed = true }

  observe(now: number, tracked: () => Set<number>, poolEmpty: boolean): readonly number[] {
    if (this.inFlight !== null || (this.scanAt !== 0 && now - this.scanAt < STRAY_SCAN_OBSERVE_MS)) return this.observed
    if (this.deps.listAsync === undefined) this.runSync(now, tracked, poolEmpty); else void this.runAsync(now, tracked, poolEmpty)
    return this.observed
  }

  reap(now: number, tracked: () => Set<number>): number {
    if (this.deps.listAsync === undefined) return this.runSync(now, tracked, true)
    void this.runAsync(now, tracked, true); return 0
  }

  private makeInput = (tracked: () => Set<number>): (() => StrayScanInput) => () => ({
    parentPid: process.pid, trackedPids: tracked(),
    ...(this.ownership.ownedLogDir !== undefined ? { ownedLogDir: this.ownership.ownedLogDir } : {}),
    ...(this.ownership.requireOwnership !== undefined ? { requireOwnership: this.ownership.requireOwnership } : {}),
  })

  private runSync(now: number, tracked: () => Set<number>, kill: boolean): number {
    const input = this.makeInput(tracked)(), result = reapStrayAcpProcesses(this.deps, input, { kill })
    return this.finish(now, result, kill && result.strays.length > 0 ? reapStrayAcpProcesses(this.deps, input, { kill: false }).strays : result.strays)
  }

  private runAsync(now: number, tracked: () => Set<number>, kill: boolean): Promise<void> {
    const input = this.makeInput(tracked)
    return (this.inFlight = (async () => {
      try {
        const result = await reapStrayAcpProcessesAsync(this.deps, input, { kill, canKill: () => !this.disposed })
        const observed = kill && result.strays.length > 0 ? (await reapStrayAcpProcessesAsync(this.deps, input, { kill: false })).strays : result.strays
        if (!this.disposed) this.finish(now, result, observed)
      } catch { /* keep previous observation */ }
    })().finally(() => { this.inFlight = null }))
  }

  private finish(now: number, result: ReapStrayResult, observed: readonly number[]): number {
    if (result.killed.length > 0) {
      this.reaped += result.strays.length
      this.log(`[acp-pool] reaped ${result.strays.length} stray agy acp process(es): ${result.killed.join(',')}`)
    }
    this.observed = observed; this.scanAt = now
    return result.killed.length > 0 ? result.strays.length : 0
  }
}
