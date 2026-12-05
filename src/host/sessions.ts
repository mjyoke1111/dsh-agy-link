import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { writeFileAtomicSync } from '../common/atomic-write.ts'
import { statSafe } from '../common/fast-io.ts'

export interface InterruptedSubagentRecord {
  conversationId: string; role: string; typeName?: string; lastAction?: string
}

export interface SessionBinding {
  conversationId: string; lastMessageCount: number; lastSurfaceChars?: number; lastCompactionKey?: string
  updatedAt: number; model?: string; sentImageIds?: string[]; sentSystemHash?: string
  sentSnapshotHashes?: Record<string, string>; prefixFilesExpireAt?: number; interrupted?: boolean
  interruptedSubagents?: InterruptedSubagentRecord[]; lastInputTokens?: number; cwd?: string
}

export const SENT_IMAGE_IDS_MAX = 64

export class SessionStore {
  private data: Record<string, SessionBinding> = {}
  private readonly dirty = new Set<string>()
  private readonly removed = new Set<string>()
  private lastMtimeMs = 0
  private lastSize = -1

  constructor(private readonly file: string) { this.load() }

  private readParsed(target: string): Record<string, SessionBinding> | null {
    try {
      const v = JSON.parse(readFileSync(target, 'utf8'))
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, SessionBinding>) : null
    } catch { return null }
  }

  private updateStat(): void {
    const st = statSafe(this.file)
    this.lastMtimeMs = st ? st.mtimeMs : 0
    this.lastSize = st ? st.size : -1
  }

  private load(): void {
    const loaded = this.readParsed(this.file) ?? this.readParsed(this.file + '.last-good')
    if (loaded !== null) this.data = loaded
    this.updateStat()
  }

  private reloadIfChanged(): void {
    const st = statSafe(this.file)
    if (!st || !st.isFile() || (st.mtimeMs === this.lastMtimeMs && st.size === this.lastSize)) return
    const onDisk = this.readParsed(this.file)
    this.lastMtimeMs = st.mtimeMs; this.lastSize = st.size
    if (!onDisk) return
    for (const [k, diskVal] of Object.entries(onDisk)) {
      if (this.removed.has(k) || this.dirty.has(k)) continue
      const cur = this.data[k]
      if (!cur || (diskVal?.updatedAt ?? 0) >= (cur.updatedAt ?? 0)) this.data[k] = diskVal
    }
  }

  get(key: string): SessionBinding | undefined { this.reloadIfChanged(); return this.data[key] }
  set(key: string, b: SessionBinding): void { this.data[key] = b; this.dirty.add(key); this.removed.delete(key); this.persist() }
  delete(key: string): void { delete this.data[key]; this.dirty.delete(key); this.removed.add(key); this.persist() }
  all(): Readonly<Record<string, SessionBinding>> { this.reloadIfChanged(); return this.data }

  clear(): void {
    this.reloadIfChanged()
    for (const key of Object.keys(this.data)) this.removed.add(key)
    this.data = {}; this.dirty.clear(); this.persist()
  }

  private dropKey(key: string): void { delete this.data[key]; this.dirty.delete(key); this.removed.add(key) }

  pruneStaleBindings(cutoffMs = Date.now() - 30 * 86_400_000, maxEntries = 2_000): number {
    this.reloadIfChanged()
    let pruned = 0
    for (const [key, b] of Object.entries(this.data)) if ((b?.updatedAt ?? 0) < cutoffMs) { this.dropKey(key); pruned++ }
    const entries = Object.entries(this.data)
    if (entries.length > maxEntries) {
      entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0))
      for (let i = maxEntries; i < entries.length; i++) { this.dropKey(entries[i]![0]); pruned++ }
    }
    if (pruned > 0) this.persist()
    return pruned
  }

  cleanupStaleAccounts(validAccountIds: Set<string>): void {
    this.reloadIfChanged()
    let changed = false
    for (const key of Object.keys(this.data)) {
      const colon = key.lastIndexOf(':')
      if (colon >= 0) {
        const accId = key.slice(colon + 1)
        if (/^acc_[A-Za-z0-9_]+$/.test(accId) && !validAccountIds.has(accId)) { this.dropKey(key); changed = true }
      }
    }
    if (changed) this.persist()
  }

  private persist(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const merged: Record<string, SessionBinding> = (this.dirty.size > 0 || this.removed.size > 0) ? (this.readParsed(this.file) ?? {}) : {}
      for (const key of this.removed) delete merged[key]
      for (const key of this.dirty) {
        const b = this.data[key]
        if (b !== undefined) {
          const existing = merged[key]
          if (!existing || (b.updatedAt ?? 0) >= (existing.updatedAt ?? 0)) merged[key] = b
        }
      }
      const body = JSON.stringify(merged, null, 2)
      writeFileAtomicSync(this.file, body)
      try { writeFileAtomicSync(this.file + '.last-good', body) } catch {}
      this.updateStat()
      this.data = merged; this.dirty.clear(); this.removed.clear()
    } catch (err) {
      try { console.error('[dsh-agy-link] sessions persist failed: ' + String(err)) } catch {}
    }
  }
}
