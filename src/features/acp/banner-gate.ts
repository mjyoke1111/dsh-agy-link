import { isAgyFailureBanner, isAgyQuotaBannerLine, TrailingBannerTracker, type AgyEvent } from '../../common/types.ts'

const MAX_PENDING_WARN_CHARS = 320
const WARN_START_RE = /^\s*⚠/
const LINE_SPLIT_RE = /\r?\n/

export interface GatedAcpEvent { ev: AgyEvent; update: Record<string, unknown> }

function isPotentialWarnContinuation(text: string): boolean {
  const trimmedStart = text.trimStart()
  if (!trimmedStart.startsWith('⚠') || trimmedStart.length > MAX_PENDING_WARN_CHARS) return false
  const lines = text.split(LINE_SPLIT_RE)
  if (lines.length === 1) return true
  if (isAgyFailureBanner(text) || isAgyQuotaBannerLine(text.trim())) return true
  if (lines.length >= 2 && lines[lines.length - 1]!.trim() === '') {
    const trimmed = text.trim()
    return isAgyFailureBanner(trimmed) || isAgyQuotaBannerLine(trimmed)
  }
  return false
}

export class AcpBannerGate {
  private held: GatedAcpEvent[] = []
  private heldText = ''

  constructor(private readonly banners: TrailingBannerTracker) {}

  push(ev: AgyEvent, update: Record<string, unknown>): GatedAcpEvent[] {
    if (ev.kind === 'init') return [{ ev, update }]
    if (ev.kind !== 'step' || ev.stepKind !== 'text') {
      const released = this.flush()
      this.banners.note(ev)
      released.push({ ev, update })
      return released
    }
    if (this.held.length > 0) {
      this.held.push({ ev, update }); this.heldText += ev.text
      if (isPotentialWarnContinuation(this.heldText)) return []
      const items = this.held
      this.held = []; this.heldText = ''
      for (const item of items) this.banners.note(item.ev)
      return items
    }
    if (WARN_START_RE.test(ev.text) && isPotentialWarnContinuation(ev.text)) {
      this.held.push({ ev, update }); this.heldText = ev.text
      return []
    }
    const lastNl = ev.text.lastIndexOf('\n')
    if (lastNl >= 0) {
      const tail = ev.text.slice(lastNl + 1)
      if (WARN_START_RE.test(tail) && isPotentialWarnContinuation(tail)) {
        const prefixEv: AgyEvent = { ...ev, text: ev.text.slice(0, lastNl + 1) }
        this.banners.note(prefixEv)
        this.held.push({ ev: { ...ev, text: tail }, update }); this.heldText = tail
        return [{ ev: prefixEv, update }]
      }
    }
    return this.banners.note(ev) ? [] : [{ ev, update }]
  }

  flush(): GatedAcpEvent[] {
    if (this.held.length === 0) return []
    const combined = this.heldText, items = this.held
    this.held = []; this.heldText = ''
    if (isAgyFailureBanner(combined)) { this.banners.note({ kind: 'step', stepKind: 'text', text: combined }); return [] }
    if (isAgyQuotaBannerLine(combined)) return []
    this.banners.note({ kind: 'step', stepKind: 'text', text: combined })
    return items
  }

  reset(): void { this.held = []; this.heldText = '' }
}
