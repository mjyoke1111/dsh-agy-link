import { RunRecording } from './recording.ts'

const MAX_RETAINED_RUNS = 8

export class RunRegistry {
  private readonly runs = new Map<string, RunRecording>()
  private readonly pinned = new Map<string, number>()

  create(): RunRecording { const rec = new RunRecording(); this.remember(rec); return rec }
  remember(rec: RunRecording): void { if (this.runs.has(rec.runId)) this.runs.delete(rec.runId); this.runs.set(rec.runId, rec); this.evict() }
  get(runId: string): RunRecording | undefined { return this.runs.get(runId) }
  pin(runId: string): void { this.pinned.set(runId, (this.pinned.get(runId) ?? 0) + 1) }
  unpin(runId: string): void { const n = this.pinned.get(runId); if (n === undefined) return; if (n <= 1) this.pinned.delete(runId); else this.pinned.set(runId, n - 1) }
  forget(runId: string): void { this.runs.delete(runId); this.pinned.delete(runId) }
  get runIds(): readonly string[] { return [...this.runs.keys()] }
  get size(): number { return this.runs.size }
  get pinnedCount(): number { return this.pinned.size }

  private evict(): void {
    while (this.runs.size > MAX_RETAINED_RUNS) {
      let newest: string | undefined, victim: string | undefined
      for (const id of this.runs.keys()) newest = id
      for (const [id, rec] of this.runs) if (id !== newest && rec.isSettled && !this.pinned.has(id)) { victim = id; break }
      if (victim === undefined) return
      this.runs.delete(victim)
    }
  }
}
