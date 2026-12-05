import { SlotUnavailableError } from './errors.ts'
import type { CredentialPlatform } from './platform.ts'

export interface SlotLease { release(): void; identity?: string }

export function installSlotOrThrow(io: CredentialPlatform, raw: string, log: (msg: string) => void, label: string): void {
  if (io.writeSlot(raw)) return
  log('[agy-link] credential slot write failed for ' + label + ' — retrying once')
  if (io.writeSlot(raw)) return
  throw new SlotUnavailableError('could not install the ' + label + ' credential into the Windows credential slot (the write was rejected) — refusing to run, because agy would authenticate as whichever account is already in the slot')
}

export function installSlotBestEffort(io: CredentialPlatform, raw: string, log: (msg: string) => void, label: string): void {
  try { installSlotOrThrow(io, raw, log, label) } catch (err) {
    log('[agy-link] WARNING: could not restore the ' + label + ' credential into the slot (' + (err instanceof Error ? err.message : String(err)) + ') — the next run re-installs it')
  }
}
