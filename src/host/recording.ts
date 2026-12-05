import { randomUUID } from 'node:crypto'
import type { ModelFamily } from '../common/pool-types.ts'
import type { AgyEvent, RawUsage } from '../common/types.ts'
import {
  AGY_CALL_PREFIX, classifyToolError, hasUsageBreakdown, isConsumableResult, mergeSpanUsage,
  mirrorCallId, isFinishableEvent, selectSpanUsage, parseMirrorCallId, type ToolErrorKind,
} from './recording-helpers.ts'

export { AGY_CALL_PREFIX, classifyToolError, hasUsageBreakdown, mirrorCallId, parseMirrorCallId, type ToolErrorKind }
export interface RecordingFailure { kind: 'error' | 'aborted'; code: string; message: string; retryAfterMs?: number }

const waiters: unique symbol = Symbol('waiters')

export class RunRecording {
  readonly runId: string
  private readonly events: AgyEvent[] = []
  private readonly eventTimes: number[] = []
  private settled = false
  private failure: RecordingFailure | null = null
  private resultConversationId: string | null = null
  private lastStepUsageRaw: RawUsage | null = null
  private pendingSpanUsage: RawUsage | null = null
  private readonly pendingSpanStepGen = new Map<string, { output: number; thinking: number }>()
  private anyUsageEmitted = false
  private readonly stepSpeed = new Map<string, { startedAt: number; lastAt: number; outputTokens: number }>()
  private [waiters] = new Set<() => void>()
  private settleWaiters: Set<() => void> | null = null
  private fullArgs: Map<number, Record<string, unknown>> | null = null
  private thoughts: Map<number, string> | null = null
  accountHome: string | undefined = undefined
  accountId: string | undefined = undefined
  family: ModelFamily | undefined = undefined
  lastCutIndex: number | null = null
  private abortRequested = false
  requestAbort: (() => void) | null = null

  constructor(runId: string = randomUUID(), private readonly now: () => number = Date.now) { this.runId = runId }

  get isAbortRequested(): boolean { return this.abortRequested }
  markAbortRequested(): void { this.abortRequested = true }
  get lastUsage(): RawUsage | null { return this.lastStepUsageRaw }
  get isSettled(): boolean { return this.settled }
  get failureInfo(): RecordingFailure | null { return this.failure }
  get conversationId(): string | null { return this.resultConversationId }
  get hasResult(): boolean { return this.events.some((e) => e.kind === 'result') }
  get hasConsumableResult(): boolean { const r = this.getResultEvent(); return r !== null && isConsumableResult(r) }
  get length(): number { return this.events.length }
  eventAt(index: number): AgyEvent | undefined { return this.events[index] }
  eventTimestampAt(index: number): number | undefined { return this.eventTimes[index] }
  zeroDeltaUsageForCut(): RawUsage | null { return null }
  finalUsage(resultRaw: RawUsage): RawUsage { return this.lastStepUsageRaw && hasUsageBreakdown(this.lastStepUsageRaw) ? this.lastStepUsageRaw : resultRaw }
  setFullArgs(eventIndex: number, args: Record<string, unknown>): void { (this.fullArgs ??= new Map()).set(eventIndex, args) }
  setThoughts(eventIndex: number, text: string): void { (this.thoughts ??= new Map()).set(eventIndex, text) }
  getThoughts(eventIndex: number): string | undefined { return this.thoughts?.get(eventIndex) }

  append(ev: AgyEvent): void {
    if (this.settled) return
    this.events.push(ev)
    const now = this.now()
    this.eventTimes.push(now)
    if (ev.kind === 'result') this.resultConversationId = ev.conversationId ?? null
    else if (ev.kind === 'init' && typeof ev.conversationId === 'string' && ev.conversationId) this.resultConversationId ??= ev.conversationId
    if (ev.kind === 'step' && ev.usage) {
      const out = typeof ev.usage.output_tokens === 'number' && Number.isFinite(ev.usage.output_tokens) ? ev.usage.output_tokens : 0
      if (out > 0) {
        const prev = this.stepSpeed.get(ev.stepKey)
        if (prev) { prev.lastAt = now; prev.outputTokens = out }
        else this.stepSpeed.set(ev.stepKey, { startedAt: now, lastAt: now, outputTokens: out })
      }
    }
    this.wake()
  }

  speedStats(): { lastTps: number | null; avgTps: number | null; outputTokens: number; measuredSteps: number; generatingMs: number } {
    let tokens = 0, ms = 0, steps = 0, lastTps: number | null = null
    for (const s of this.stepSpeed.values()) {
      tokens += s.outputTokens
      const w = s.lastAt - s.startedAt
      if (s.outputTokens > 0 && w >= 500) { ms += w; steps++ }
    }
    for (let i = this.events.length - 1; i >= 0; i--) {
      const ev = this.events[i]
      if (ev?.kind !== 'step') continue
      const s = this.stepSpeed.get(ev.stepKey)
      if (!s) continue
      if (s.outputTokens > 0 && s.lastAt - s.startedAt >= 500) lastTps = s.outputTokens / ((s.lastAt - s.startedAt) / 1000)
      break
    }
    if (tokens === 0) {
      let envelope = 0
      for (let i = this.events.length - 1; i >= 0; i--) {
        const ev = this.events[i]
        if (ev?.kind === 'result' && ev.usage) { const o = ev.usage.output_tokens; envelope = typeof o === 'number' && Number.isFinite(o) && o > 0 ? o : 0; break }
      }
      const first = this.eventTimes[0], last = this.eventTimes[this.eventTimes.length - 1], spanMs = first !== undefined && last !== undefined ? last - first : 0
      if (envelope > 0 && spanMs >= 500) { const tps = envelope / (spanMs / 1000); return { lastTps: tps, avgTps: tps, outputTokens: envelope, measuredSteps: 1, generatingMs: spanMs } }
    }
    return { lastTps, avgTps: ms > 0 ? tokens / (ms / 1000) : null, outputTokens: tokens, measuredSteps: steps, generatingMs: ms }
  }

  noteStepUsage(raw: RawUsage, stepKey?: string): void {
    this.lastStepUsageRaw = raw
    if (!Object.keys(raw).length) return
    const key = stepKey || `__anon_${this.pendingSpanStepGen.size}`, prevGen = this.pendingSpanStepGen.get(key)
    const nextOut = typeof raw.output_tokens === 'number' && Number.isFinite(raw.output_tokens) ? raw.output_tokens : 0
    const nextThink = typeof raw.thinking_tokens === 'number' && Number.isFinite(raw.thinking_tokens) ? raw.thinking_tokens : 0
    this.pendingSpanStepGen.set(key, { output: nextOut, thinking: nextThink })
    this.pendingSpanUsage = mergeSpanUsage(this.pendingSpanUsage, raw, prevGen, nextOut, nextThink)
  }

  consumeSpanUsage(resultRaw?: RawUsage): RawUsage | null {
    const pending = this.pendingSpanUsage
    if (pending !== null) { this.pendingSpanUsage = null; this.pendingSpanStepGen.clear() }
    const out = selectSpanUsage(pending, resultRaw, this.anyUsageEmitted)
    if (out !== null) this.anyUsageEmitted = true
    return out
  }

  settle(failure: RecordingFailure | null): void {
    if (this.settled) return
    this.settled = true; this.failure = failure; this.wake()
    if (this.settleWaiters !== null) { for (const w of this.settleWaiters) w(); this.settleWaiters.clear(); this.settleWaiters = null }
  }

  whenSettled(): Promise<void> {
    return this.settled ? Promise.resolve() : new Promise<void>((resolve) => { (this.settleWaiters ??= new Set()).add(resolve) })
  }

  private wake(): void { for (const w of this[waiters]) w(); this[waiters].clear() }

  hasFinishableEventFrom(from: number, cutOnTool = true): boolean {
    for (let i = Math.max(0, from); i < this.events.length; i++) if (isFinishableEvent(this.events[i]!, cutOnTool)) return true
    return false
  }

  getResultEvent(): { ok: boolean; response: string; error?: string } | null {
    for (let i = this.events.length - 1; i >= 0; i--) {
      const ev = this.events[i]
      if (ev?.kind === 'result') return { ok: ev.ok, response: ev.response, ...(ev.error === undefined ? {} : { error: ev.error }) }
    }
    return null
  }

  hasConsumableResultFrom(from: number): boolean {
    for (let i = Math.max(0, from); i < this.events.length; i++) {
      const ev = this.events[i]
      if (ev?.kind === 'result' && isConsumableResult(ev)) return true
    }
    return false
  }

  sawTextBefore(index: number): boolean {
    for (let i = 0; i < Math.min(index, this.events.length); i++) {
      const ev = this.events[i]
      if (ev?.kind === 'step' && ev.stepKind === 'text' && ev.text !== '') return true
    }
    return false
  }

  async *eventsFrom(from: number): AsyncGenerator<AgyEvent> {
    for (let cursor = from; ; ) {
      while (cursor < this.events.length) yield this.events[cursor++]!
      if (this.settled) return
      await new Promise<void>((resolve) => { this[waiters].add(resolve) })
    }
  }

  toolEventAt(eventIndex: number): { name: string; args?: unknown; output?: unknown; error?: string } | null {
    const ev = this.events[eventIndex]
    if (ev?.kind !== 'step' || ev.stepKind !== 'tool' || !ev.tool) return null
    const full = this.fullArgs?.get(eventIndex)
    return full ? { ...ev.tool, args: { ...full, ...(typeof ev.tool.args === 'object' ? (ev.tool.args as Record<string, unknown>) : {}) } } : ev.tool
  }

  toolErrors(): string[] {
    const errors: string[] = []
    for (const ev of this.events) if (ev.kind === 'step' && ev.stepKind === 'tool' && ev.tool?.error !== undefined) errors.push(ev.tool.error)
    return errors
  }
}
