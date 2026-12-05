import type { RawUsage } from '../../common/types.ts'
import type { ChecklistStepItem } from '../../common/checklist.ts'
import { seatForModel, shortModelName, type SeatRole } from '../../common/seat.ts'
import { toolStepBrief } from '../../provider/mirror/brief.ts'
import { snapshotSessionSubagents, type SubagentSnapshotItem } from '../subagent/live.ts'

const MAX_STEPS = 120, MAX_SESSIONS = 8, MAX_PLAN_CHARS = 12_000, MAX_BRIEF_CHARS = 120, MAX_BACKGROUND_LINES = 40

export type OrchestrationTodoState = 'pending' | 'in_progress' | 'done'
export type OrchestrationStepState = 'ACTIVE' | 'DONE' | 'ERROR' | 'CANCELED'
export interface OrchestrationTodo { text: string; state: OrchestrationTodoState }
export interface OrchestrationSeat { role: SeatRole; model: string; short: string; calls: number; contextTokens?: number; cacheReadTokens?: number; inputTokens: number; outputTokens: number; lastAt: number }
export interface OrchestrationStep { seq: number; tool: string; brief: string; seat: SeatRole; model?: string; state: OrchestrationStepState; startedAt: number; endedAt?: number }
export interface OrchestrationContext { used?: number; size?: number; seat?: SeatRole; at: number }
export interface OrchestrationBackground { taskId: string; lines: string[]; skipped: number; updatedAt: number }
export interface OrchestrationSnapshot {
  session: string; conversationId: string; live: boolean; seats: OrchestrationSeat[]; steps: OrchestrationStep[]
  todos: OrchestrationTodo[]; plan?: { text: string; at: number }; mode?: string; title?: string
  context: OrchestrationContext; subagents: SubagentSnapshotItem[]; background: OrchestrationBackground[]; updatedAt: number
}

const numOf = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

function stepState(raw: unknown): OrchestrationStepState {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  if (!s || s === 'ACTIVE' || s === 'PENDING' || s === 'IN_PROGRESS' || s === 'RUNNING') return 'ACTIVE'
  if (s === 'ERROR' || s === 'FAILED' || s === 'FAILURE') return 'ERROR'
  return s === 'CANCELED' || s === 'CANCELLED' ? 'CANCELED' : 'DONE'
}

function briefFor(tool: string, args: unknown): string {
  if (!tool) return ''
  try { const s = toolStepBrief(tool, args); return s.length > MAX_BRIEF_CHARS ? s.slice(0, MAX_BRIEF_CHARS) + '…' : s }
  catch { return tool }
}

export class OrchestrationLedger {
  private readonly seats = new Map<string, OrchestrationSeat>()
  private readonly steps: OrchestrationStep[] = []
  private readonly openSteps = new Map<string, OrchestrationStep>()
  private seq = 0
  private todos: OrchestrationTodo[] = []
  private plan?: { text: string; at: number }
  private mode: string | undefined
  private title: string | undefined
  private context: OrchestrationContext = { at: 0 }
  private readonly background = new Map<string, OrchestrationBackground>()
  private lastModel = ''
  private touchedAt = Date.now()
  live = false

  constructor(readonly session: string, public conversationId: string) {}

  beginTurn(): void {
    this.seats.clear(); this.steps.length = 0; this.openSteps.clear()
    this.todos = []; this.plan = undefined; this.seq = 0; this.lastModel = ''; this.live = true; this.touch()
  }
  resume(): void { this.live = true; this.touch() }
  settle(): void { for (const s of this.openSteps.values()) s.state = 'DONE'; this.openSteps.clear(); this.live = false; this.touch() }
  private touch(): void { this.touchedAt = Date.now() }
  get idleSince(): number { return this.touchedAt }
  get currentModel(): string { return this.lastModel }

  private seatFor(model: string, at: number): OrchestrationSeat {
    const role = seatForModel(model), key = model || role
    let seat = this.seats.get(key)
    if (!seat) { seat = { role, model, short: shortModelName(model) || role, calls: 0, inputTokens: 0, outputTokens: 0, lastAt: at }; this.seats.set(key, seat) }
    return seat
  }

  noteTranscriptSample(model: string, usage: RawUsage): void {
    if (!model) return
    const at = Date.now()
    this.lastModel = model
    const seat = this.seatFor(model, at)
    seat.calls += 1; seat.lastAt = at
    const input = numOf(usage.input_tokens) ?? 0, cacheRead = numOf(usage.cache_read_tokens) ?? 0, output = numOf(usage.output_tokens) ?? 0
    seat.inputTokens += input; seat.outputTokens += output
    if (input > 0 || cacheRead > 0) seat.contextTokens = input + cacheRead
    if (cacheRead > 0) seat.cacheReadTokens = cacheRead
    this.touch()
  }

  noteContext(used: number | undefined, size: number | undefined): void {
    if (used === undefined && size === undefined) return
    const u = used ?? this.context.used, s = size ?? this.context.size
    this.context = { ...(u !== undefined ? { used: u } : {}), ...(s !== undefined ? { size: s } : {}), seat: seatForModel(this.lastModel), at: Date.now() }
    this.touch()
  }

  noteTool(input: { callId: string; tool: string; args?: unknown; state?: string; at?: number }): void {
    const at = input.at ?? Date.now(), state = stepState(input.state), ex = this.openSteps.get(input.callId)
    if (ex) {
      ex.state = state
      if (state !== 'ACTIVE') { ex.endedAt = at; this.openSteps.delete(input.callId) }
      if (input.tool) ex.tool = input.tool
      this.touch()
      return
    }
    const step: OrchestrationStep = {
      seq: ++this.seq, tool: input.tool, brief: briefFor(input.tool, input.args), seat: seatForModel(this.lastModel),
      ...(this.lastModel ? { model: this.lastModel } : {}), state, startedAt: at, ...(state !== 'ACTIVE' ? { endedAt: at } : {}),
    }
    this.steps.push(step)
    if (state === 'ACTIVE') this.openSteps.set(input.callId, step)
    if (this.steps.length > MAX_STEPS) this.steps.splice(0, this.steps.length - MAX_STEPS)
    this.touch()
  }

  notePlanEntries(entries: Array<{ text: string; state: OrchestrationTodoState }>): void { if (entries.length) { this.todos = entries; this.touch() } }
  noteStepsTodos(items: readonly ChecklistStepItem[]): void {
    if (!items.length) return
    this.todos = items.map((it) => ({ text: it.title, state: it.status === 'done' ? 'done' : it.status === 'in_progress' ? 'in_progress' : 'pending' }))
    this.touch()
  }
  notePlan(text: string): void {
    const body = text.trim()
    if (body) { this.plan = { text: body.length > MAX_PLAN_CHARS ? body.slice(0, MAX_PLAN_CHARS) + '\n\n…' : body, at: Date.now() }; this.touch() }
  }
  noteMode(modeId: string): void { if (modeId.trim()) { this.mode = modeId.trim(); this.touch() } }
  noteTitle(title: string): void { if (title.trim()) { this.title = title.trim(); this.touch() } }

  noteBackground(taskId: string, lines: readonly string[], skipped = 0): void {
    const id = taskId || 'task'
    let entry = this.background.get(id)
    if (!entry) { entry = { taskId: id, lines: [], skipped: 0, updatedAt: 0 }; this.background.set(id, entry) }
    for (const l of lines) { const t = l.trim(); if (t) entry.lines.push(t) }
    if (entry.lines.length > MAX_BACKGROUND_LINES) entry.lines.splice(0, entry.lines.length - MAX_BACKGROUND_LINES)
    entry.skipped += Math.max(0, skipped); entry.updatedAt = Date.now(); this.touch()
  }

  snapshot(): OrchestrationSnapshot {
    return {
      session: this.session, conversationId: this.conversationId, live: this.live,
      seats: [...this.seats.values()].sort((a, b) => a.role.localeCompare(b.role)),
      steps: [...this.steps], todos: [...this.todos],
      ...(this.plan ? { plan: { ...this.plan } } : {}), ...(this.mode ? { mode: this.mode } : {}), ...(this.title ? { title: this.title } : {}),
      context: { ...this.context }, subagents: snapshotSessionSubagents(this.session),
      background: [...this.background.values()].map((b) => ({ ...b, lines: [...b.lines] })), updatedAt: this.touchedAt,
    }
  }
}

const ledgers = new Map<string, OrchestrationLedger>()

export function attachOrchestration(sessionKey: string, conversationId: string): OrchestrationLedger {
  if (!sessionKey) return new OrchestrationLedger('', conversationId)
  let ledger = ledgers.get(sessionKey)
  if (!ledger) { ledger = new OrchestrationLedger(sessionKey, conversationId); ledgers.set(sessionKey, ledger) }
  else { if (conversationId) ledger.conversationId = conversationId; ledgers.delete(sessionKey); ledgers.set(sessionKey, ledger) }
  while (ledgers.size > MAX_SESSIONS) {
    const k = ledgers.keys().next().value
    if (k === undefined || k === sessionKey) break
    ledgers.delete(k)
  }
  return ledger
}

export const detachOrchestration = (ledger: OrchestrationLedger): void => { ledger.settle() }
export const snapshotOrchestration = (session: string): OrchestrationSnapshot | null => ledgers.get(session)?.snapshot() ?? null
export const orchestrationSessions = (): string[] => [...ledgers.keys()]
export const resetOrchestrationForTests = (): void => { ledgers.clear() }
