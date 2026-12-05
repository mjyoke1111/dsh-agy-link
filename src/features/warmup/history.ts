import { join } from 'node:path'
import { tryWriteFileAtomic } from '../../common/atomic-write.ts'
import { stateDir } from '../../common/config.ts'
import { readJsonCached } from '../../common/fast-io.ts'
import { THIRTY_DAYS_MS } from './policy.ts'

export class WarmupHistoryStore {
  private history = new Map<string, number>()
  private filePath: string

  constructor(filePath?: string) {
    this.filePath = filePath ?? join(stateDir(), 'warmup-history.json')
    this.load()
  }

  load(): void {
    const data = readJsonCached<Record<string, unknown> | null>(this.filePath, null)
    if (!data || typeof data !== 'object' || Array.isArray(data)) return
    const next = new Map<string, number>()
    for (const [k, v] of Object.entries(data)) if (typeof v === 'number' && Number.isFinite(v)) next.set(k, v)
    this.history = next
  }

  save(): void {
    this.pruneOldEntries()
    tryWriteFileAtomic(this.filePath, JSON.stringify(Object.fromEntries(this.history.entries()), null, 2))
  }

  checkCooldown(key: string, cooldownMs: number, now = Date.now()): boolean {
    this.load()
    const last = this.history.get(key)
    return last !== undefined && now - last < cooldownMs
  }

  lastRecordedAt(key: string): number | undefined { this.load(); return this.history.get(key) }

  record(key: string, now = Date.now()): void { this.load(); this.history.set(key, now); this.save() }

  hasPrefix(prefix: string): boolean {
    this.load()
    for (const k of this.history.keys()) if (k.startsWith(prefix)) return true
    return false
  }

  delete(key: string): void { this.load(); if (this.history.delete(key)) this.save() }

  deleteByPrefix(prefix: string): void {
    this.load()
    let changed = false
    for (const k of [...this.history.keys()]) {
      if (k === prefix || k.startsWith(`${prefix}:`)) { this.history.delete(k); changed = true }
    }
    if (changed) this.save()
  }

  pruneOldEntries(now = Date.now()): void {
    const cutoff = now - THIRTY_DAYS_MS
    for (const [k, ts] of this.history.entries()) if (ts < cutoff) this.history.delete(k)
  }

  entriesSnapshot(): ReadonlyMap<string, number> { return new Map(this.history) }

  clear(): void { this.history.clear(); this.save() }
}
