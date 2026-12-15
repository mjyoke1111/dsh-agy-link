// Tracks live in-flight runs and pre-spawn pending account assignments per DSH session.
import type { ModelFamily } from '../common/pool-types.ts'
import type { ActiveRunView } from '../provider/prompt.ts'
import type { RunRecording } from './recording.ts'

export interface LiveSessionAccount { accountId: string; family: ModelFamily }
interface PendingEntry extends LiveSessionAccount { token: symbol }

export class ActiveRunTracker {
  private readonly active = new Map<string, RunRecording>()
  private readonly pending = new Map<string, PendingEntry>()
  private readonly latestGen = new Map<string, number>()
  private readonly recGen = new WeakMap<RunRecording, number>()
  private genSeq = 0

  get(sessionKey: string): RunRecording | undefined { return this.active.get(sessionKey) }
  get size(): number { return this.active.size }

  register(sessionKey: string, rec: RunRecording): void {
    const gen = ++this.genSeq
    this.recGen.set(rec, gen)
    this.latestGen.delete(sessionKey)
    this.latestGen.set(sessionKey, gen)
    if (this.latestGen.size > 256) {
      for (const k of this.latestGen.keys()) {
        if (this.latestGen.size <= 256) break
        if (k !== sessionKey && !this.active.has(k)) this.latestGen.delete(k)
      }
    }
    this.active.set(sessionKey, rec)
  }

  set(sessionKey: string, rec: RunRecording): this { this.register(sessionKey, rec); return this }
  delete(sessionKey: string): boolean { return this.active.delete(sessionKey) }
  unregister(sessionKey: string, rec: RunRecording): void { if (this.active.get(sessionKey) === rec) this.active.delete(sessionKey) }

  isSuperseded(sessionKey: string, rec: RunRecording): boolean {
    const cur = this.active.get(sessionKey)
    if (cur !== undefined && cur !== rec) return true
    const mine = this.recGen.get(rec), latest = this.latestGen.get(sessionKey)
    return mine !== undefined && latest !== undefined && latest > mine
  }

  promptView(sessionKey: string): ActiveRunView | undefined {
    const rec = this.active.get(sessionKey)
    if (!rec) return undefined
    return { isSettled: rec.isSettled, conversationId: rec.conversationId, ...(rec.accountHome === undefined ? {} : { accountHome: rec.accountHome }) }
  }

  attemptHooks() {
    return {
      registerActiveRun: (k: string, r: RunRecording) => this.register(k, r),
      unregisterActiveRun: (k: string, r: RunRecording) => this.unregister(k, r),
      isSuperseded: (k: string, r: RunRecording) => this.isSuperseded(k, r),
    }
  }

  setPending(sessionKey: string, accountId: string, family: ModelFamily): symbol {
    const token = Symbol('pending-run')
    this.pending.set(sessionKey, { accountId, family, token })
    return token
  }

  clearPending(sessionKey: string, token: symbol): void {
    if (this.pending.get(sessionKey)?.token === token) this.pending.delete(sessionKey)
  }

  activeAccountFor(sessionKey: string): LiveSessionAccount | undefined {
    if (!sessionKey) return undefined
    const live = this.active.get(sessionKey)
    if (live && !live.isSettled && live.accountId !== undefined && live.family !== undefined) {
      return { accountId: live.accountId, family: live.family }
    }
    const pend = this.pending.get(sessionKey)
    return pend ? { accountId: pend.accountId, family: pend.family } : undefined
  }
}
