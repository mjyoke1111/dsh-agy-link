import { join } from 'node:path'
import { statSafe } from '../../common/fast-io.ts'
import { extractQuotaErrorModel, isTransientBurstRateLimit, looksLikeHardRateLimit, looksLikeTosViolation, parseResetDurationMs } from '../../common/types.ts'
import { createTranscriptCursor, fileSizeOrZero, readTranscriptDelta, type TranscriptCursor } from './transcript-cursor.ts'

export interface SubagentQuotaExhaustedInfo {
  source: 'subagent-transcript' | 'parent-system-message' | 'tool-step' | 'parent-retry-loop'
  errorText: string; model?: string; resetMs?: number; modelScoped?: boolean; role?: string; conversationId?: string
}

const AUTH_QUOTA_RE = /\bQUOTA_EXHAUSTED\b|individual quota reached/i
const STOP_HOOK_RE = /Stop hook blocked termination/i
const FAILED_STATUSES = new Set(['ERROR', 'FAILED', 'CANCELED', 'CANCELLED'])

function resolveTranscriptPath(brainDir: string): { path: string; isFull: boolean } | null {
  const logsDir = join(brainDir, '.system_generated', 'logs')
  const full = join(logsDir, 'transcript_full.jsonl')
  if (statSafe(full)?.isFile()) return { path: full, isFull: true }
  const compact = join(logsDir, 'transcript.jsonl')
  return statSafe(compact)?.isFile() ? { path: compact, isFull: false } : null
}

const isAuthParentQuota = (t: string): boolean => AUTH_QUOTA_RE.test(t) || ((parseResetDurationMs(t) ?? 0) > 30_000)

export class ParentQuotaMonitor {
  private cursor: TranscriptCursor | null = null
  private cursorPath = ''; private baselined = false; private usingFull = false
  private lastStepIndex = -1; private hardQuotaStreak = 0; private lastHardQuotaError = ''; private fired = false

  reset(): void {
    this.cursor = null; this.cursorPath = ''; this.baselined = false; this.usingFull = false
    this.lastStepIndex = -1; this.hardQuotaStreak = 0; this.lastHardQuotaError = ''; this.fired = false
  }

  baseline(brainDir: string): void {
    this.baselined = true
    const resolved = resolveTranscriptPath(brainDir)
    if (!resolved) { this.cursor = null; this.cursorPath = ''; this.usingFull = false; return }
    this.usingFull = resolved.isFull; this.cursorPath = resolved.path
    this.cursor = createTranscriptCursor(fileSizeOrZero(resolved.path))
    this.hardQuotaStreak = 0; this.lastHardQuotaError = ''; this.fired = false
  }

  poll(brainDir: string, onHit: (info: SubagentQuotaExhaustedInfo) => void): void {
    const resolved = resolveTranscriptPath(brainDir)
    if (!resolved) return
    if (!this.cursor || (resolved.isFull && !this.usingFull) || this.cursorPath !== resolved.path) {
      const start = this.baselined && resolved.isFull && !this.usingFull && this.lastStepIndex < 0 ? fileSizeOrZero(resolved.path) : 0
      this.usingFull = resolved.isFull; this.cursorPath = resolved.path; this.cursor = createTranscriptCursor(start)
    }
    for (const line of readTranscriptDelta(this.cursorPath, this.cursor)) {
      let row: { step_index?: unknown; source?: unknown; type?: unknown; status?: unknown; error?: unknown; content?: unknown }
      try { row = JSON.parse(line) as typeof row } catch { continue }
      if (typeof row.step_index === 'number') { if (row.step_index <= this.lastStepIndex) continue; this.lastStepIndex = row.step_index }
      if (row.source === 'SYSTEM' && row.type === 'ERROR_MESSAGE') {
        const errText = (typeof row.error === 'string' && row.error !== '' ? row.error : typeof row.content === 'string' ? row.content : '').trim()
        if (!errText || !looksLikeHardRateLimit(errText) || isTransientBurstRateLimit(errText) || looksLikeTosViolation(errText)) continue
        this.hardQuotaStreak += 1; this.lastHardQuotaError = errText
        if (!this.fired && this.hardQuotaStreak >= (isAuthParentQuota(errText) ? 2 : 3)) this.emitHit(errText, onHit)
      } else if (row.source === 'SYSTEM' && row.type === 'SYSTEM_MESSAGE' && typeof row.content === 'string' && STOP_HOOK_RE.test(row.content)) {
        if (!this.fired && this.hardQuotaStreak > 0 && this.lastHardQuotaError) this.emitHit(this.lastHardQuotaError, onHit)
      } else {
        const status = typeof row.status === 'string' ? row.status.trim().toUpperCase() : ''
        if ((row.type === 'PLANNER_RESPONSE' && !FAILED_STATUSES.has(status)) || (row.type === 'GENERIC' && status === 'DONE')) {
          this.hardQuotaStreak = 0; this.lastHardQuotaError = ''; this.fired = false
        }
      }
    }
  }

  private emitHit(errorText: string, onHit: (info: SubagentQuotaExhaustedInfo) => void): void {
    this.fired = true
    const model = extractQuotaErrorModel(errorText), resetMs = parseResetDurationMs(errorText)
    onHit({ source: 'parent-retry-loop', errorText, ...(model ? { model } : {}), ...(resetMs !== undefined ? { resetMs } : {}) })
  }
}
