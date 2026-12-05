import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { readJsonCached } from '../../common/fast-io.ts'
import { defaultPoolDir, writeJsonAtomic } from '../../domain/accounts/paths.ts'

const MIN_PLAUSIBLE_WINDOW = 8_000
const MAX_PLAUSIBLE_WINDOW = 20_000_000
const SAVE_DEBOUNCE_MS = 1_000

const windows = new Map<string, number>()
let loaded = false
let saveTimer: NodeJS.Timeout | null = null

const storeFile = (): string => join(dirname(defaultPoolDir(homedir())), 'agy-link', 'context-windows.json')

function loadOnce(): void {
  if (loaded) return
  loaded = true
  const raw = readJsonCached<Record<string, unknown> | null>(storeFile(), null)
  if (!raw || typeof raw !== 'object') return
  for (const [model, size] of Object.entries(raw)) {
    if (typeof size === 'number' && size >= MIN_PLAUSIBLE_WINDOW && size <= MAX_PLAUSIBLE_WINDOW) windows.set(model, Math.round(size))
  }
}

function scheduleSave(): void {
  if (saveTimer !== null) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    try {
      const file = storeFile()
      mkdirSync(dirname(file), { recursive: true })
      writeJsonAtomic(file, JSON.stringify(Object.fromEntries(windows), null, 2))
    } catch { /* ignore */ }
  }, SAVE_DEBOUNCE_MS)
  saveTimer.unref?.()
}

export function noteContextWindow(model: string, size: number | undefined): boolean {
  const id = typeof model === 'string' ? model.trim() : ''
  if (!id || size === undefined || !Number.isFinite(size) || size < MIN_PLAUSIBLE_WINDOW || size > MAX_PLAUSIBLE_WINDOW) return false
  loadOnce()
  const rounded = Math.round(size)
  if (windows.get(id) === rounded) return false
  windows.set(id, rounded)
  scheduleSave()
  return true
}

export function learnedContextWindow(model: string): number | undefined {
  const id = typeof model === 'string' ? model.trim() : ''
  if (!id) return undefined
  loadOnce()
  const exact = windows.get(id)
  if (exact !== undefined) return exact
  const b = id.toLowerCase()
  let match: number | undefined
  for (const [key, size] of windows) {
    const a = key.toLowerCase()
    if (a.startsWith(b) || b.startsWith(a)) {
      if (match !== undefined && match !== size) return undefined
      match = size
    }
  }
  return match
}

export function resetLearnedContextWindowsForTests(): void {
  windows.clear(); loaded = true
  if (saveTimer !== null) { clearTimeout(saveTimer); saveTimer = null }
}
