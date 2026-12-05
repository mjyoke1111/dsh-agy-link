import type { RawUsage } from '../../common/types.ts'
import { seatForModel, shortModelName, type SeatRole } from '../../common/seat.ts'

export interface ToolSeatEntry { seat: SeatRole; model?: string; short?: string; tool: string; at: number }

const MAX_RUNS = 16
const MAX_STEPS_PER_RUN = 4000
const byRun = new Map<string, Map<number, ToolSeatEntry>>()

function touch(runId: string): Map<number, ToolSeatEntry> {
  const steps = byRun.get(runId) ?? new Map<number, ToolSeatEntry>()
  byRun.delete(runId); byRun.set(runId, steps)
  while (byRun.size > MAX_RUNS) { const k = byRun.keys().next().value; if (k === undefined) break; byRun.delete(k) }
  return steps
}

export function noteToolSeat(runId: string, step: number, tool: string, model: string, _usage?: RawUsage): void {
  if (!runId) return
  const steps = touch(runId), clean = typeof model === 'string' ? model.trim() : ''
  steps.set(step, { seat: seatForModel(clean), ...(clean ? { model: clean, short: shortModelName(clean) } : {}), tool, at: Date.now() })
  while (steps.size > MAX_STEPS_PER_RUN) { const k = steps.keys().next().value; if (k === undefined) break; steps.delete(k) }
}

export function toolSeatsForRun(runId: string): Record<string, ToolSeatEntry> {
  const steps = byRun.get(runId)
  if (!steps) return {}
  const out: Record<string, ToolSeatEntry> = {}
  for (const [step, entry] of steps) out[String(step)] = entry
  return out
}

export function resetToolSeatsForTests(): void { byRun.clear() }

export function noteToolSeatFromRecording(rec: { runId: string; eventAt(step: number): unknown }, step: number, tool: string): void {
  try {
    const ev = rec.eventAt(step) as { model?: string } | undefined
    noteToolSeat(rec.runId, step, tool, typeof ev?.model === 'string' ? ev.model : '')
  } catch {}
}
