import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { Err, type AgyEvent } from '../common/types.ts'
import type { CompactionNotice } from '../common/compaction.ts'
import type { RunRecording } from '../host/recording.ts'
import type { RunRegistry } from '../host/run-registry.ts'
import { EventMapper } from '../host/mapper.ts'
import { readFullToolArgs, readStepThoughts } from '../host/agy-db.ts'
import { getGitHeadContentAsync, unwrapMcpTool } from '../host/mirror-tool.ts'
import type { GoalContext } from '../host/dsh-goal.ts'
import { NO_BRIDGE_TOOLS, type BridgeToolSupport } from '../host/host-tools.ts'

const RE_WS = /\s+/g
const WRITE_TOOLS = new Set(['write_to_file', 'write_file', 'create_file'])
const brief = (s: string): string => { const f = s.trim().replace(RE_WS, ' '); return f.length > 300 ? f.slice(0, 300) + '...' : f }
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export interface SpanDeps {
  runs: RunRegistry
  getMediaBaseUrl?: () => string | null
  isMirrorToolAvailable?: (sessionId?: string) => boolean
  sessionGoal?: (sessionId: string) => { goalId: string; revision: number } | null | undefined
}

class ChunkQueue {
  private chunks: StreamChunk[] = []
  private head = 0
  private wake: (() => void) | null = null
  private closed = false
  yieldedFinish = false

  push(ch: StreamChunk): void { this.chunks.push(ch); this.wake?.(); this.wake = null }
  dropUnconsumedFinish(): void { this.chunks = this.chunks.slice(this.head).filter((ch) => ch.type !== 'finish'); this.head = 0 }
  close(): void { this.closed = true; this.wake?.(); this.wake = null }

  async *drain(): AsyncIterable<StreamChunk> {
    for (;;) {
      while (this.head < this.chunks.length) {
        const ch = this.chunks[this.head++]!
        if (this.head >= 64 && this.head * 2 >= this.chunks.length) { this.chunks = this.chunks.slice(this.head); this.head = 0 }
        if (ch.type === 'finish') this.yieldedFinish = true
        yield ch
      }
      this.chunks.length = 0; this.head = 0
      if (this.closed) return
      await new Promise<void>((resolve) => { this.wake = resolve })
    }
  }
}

function activeConversationId(rec: RunRecording, ev: AgyEvent): string | null {
  if ('conversationId' in ev && typeof ev.conversationId === 'string' && ev.conversationId !== '') return rec.conversationId ?? ev.conversationId
  const raw = 'raw' in ev && ev.raw && typeof ev.raw === 'object' ? (ev.raw as Record<string, unknown>) : null
  const su = raw?.step_update && typeof raw.step_update === 'object' ? (raw.step_update as Record<string, unknown>) : null
  return rec.conversationId ?? (typeof raw?.conversation_id === 'string' ? raw.conversation_id : null) ?? (typeof su?.conversation_id === 'string' ? su.conversation_id : null)
}

async function resolveEventThought(rec: RunRecording, ev: AgyEvent, i: number, resolved: Map<number, string>, pending: Map<number, string>): Promise<void> {
  const recorded = rec.getThoughts(i)
  if (recorded !== undefined) { resolved.set(i, recorded); return }
  if (ev.kind !== 'step') return
  const cid = activeConversationId(rec, ev)
  const stepIdx = parseInt(ev.stepKey, 10)
  if (cid === null || !Number.isFinite(stepIdx)) return
  try {
    let th = await readStepThoughts(cid, stepIdx, rec.accountHome)
    if (th === null && (ev.state === 'DONE' || (ev.usage?.thinking_tokens ?? 0) > 0 || ev.stepKind === 'thinking')) {
      await sleep(60); th = await readStepThoughts(cid, stepIdx, rec.accountHome)
      if (th === null) { await sleep(100); th = await readStepThoughts(cid, stepIdx, rec.accountHome) }
    }
    if (th && th.trim() !== '') { resolved.set(i, th); rec.setThoughts(i, th) }
    else if ((ev.usage?.thinking_tokens ?? 0) > 0 || ev.stepKind === 'thinking') pending.set(i, ev.stepKey)
  } catch {}
}

async function resolvePendingThoughts(rec: RunRecording, ev: AgyEvent, resolved: Map<number, string>, pending: Map<number, string>): Promise<void> {
  const cid = activeConversationId(rec, ev)
  if (cid === null) return
  for (const [prevI, prevKey] of Array.from(pending.entries())) {
    const idx = parseInt(prevKey, 10)
    if (!Number.isFinite(idx)) continue
    try {
      const th = await readStepThoughts(cid, idx, rec.accountHome)
      if (th && th.trim() !== '') { resolved.set(prevI, th); rec.setThoughts(prevI, th); pending.delete(prevI) }
    } catch {}
  }
}

async function resolveEventToolArgs(rec: RunRecording, ev: AgyEvent, i: number, resolved: Map<number, Record<string, unknown>>): Promise<void> {
  if (!(ev.kind === 'step' && ev.stepKind === 'tool' && ev.tool)) return
  const cid = activeConversationId(rec, ev)
  const stepIdx = parseInt(ev.stepKey, 10)
  if (cid !== null && Number.isFinite(stepIdx)) {
    try {
      let full = await readFullToolArgs(cid, stepIdx, rec.accountHome)
      if (full === null) { await sleep(50); full = await readFullToolArgs(cid, stepIdx, rec.accountHome) }
      if (full?.args !== undefined) { resolved.set(i, full.args); rec.setFullArgs(i, full.args) }
    } catch {}
  }
  const unwrapped = unwrapMcpTool(ev.tool.name, resolved.get(i) ?? ev.tool.args)
  if (!WRITE_TOOLS.has(unwrapped.tool)) return
  const a = unwrapped.input
  const targetFile = (a.TargetFile ?? a.target_file ?? a.path ?? a.AbsolutePath) as string | undefined
  if (typeof targetFile === 'string' && targetFile && !a.oldText && !a.old_string && !a.TargetContent) {
    const head = await getGitHeadContentAsync(targetFile)
    if (head !== null) { const updated = { ...a, old_string: head }; resolved.set(i, updated); rec.setFullArgs(i, updated) }
  }
}

export async function* driveSpan(
  deps: SpanDeps, rec: RunRecording, from: number, cutOnTool: boolean, useCodeWrapper: boolean,
  goalContext?: GoalContext | null, tools: BridgeToolSupport = NO_BRIDGE_TOOLS, signal?: AbortSignal,
  compactionNotice?: CompactionNotice, skipDbEnrichment = false, sessionId?: string,
): AsyncIterable<StreamChunk> {
  if (signal?.aborted) {
    rec.markAbortRequested(); rec.requestAbort?.()
    yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'aborted by caller' } } }
    return
  }
  deps.runs.remember(rec); deps.runs.pin(rec.runId)
  try {
    yield* driveSpanBody(deps, rec, from, cutOnTool, useCodeWrapper, goalContext, tools, signal, compactionNotice, skipDbEnrichment, sessionId)
  } finally {
    deps.runs.unpin(rec.runId); deps.runs.remember(rec)
  }
}

export async function* driveSpanBody(
  deps: SpanDeps, rec: RunRecording, from: number, cutOnTool: boolean, useCodeWrapper: boolean,
  goalContext?: GoalContext | null, tools: BridgeToolSupport = NO_BRIDGE_TOOLS, signal?: AbortSignal,
  compactionNotice?: CompactionNotice, skipDbEnrichment = false, sessionId?: string,
): AsyncIterable<StreamChunk> {
  const queue = new ChunkQueue()
  const resolved = new Map<number, Record<string, unknown>>()
  const resolvedThoughts = new Map<number, string>()
  const mapper = new EventMapper({
    runId: rec.runId, cutOnTool,
    ...(deps.isMirrorToolAvailable ? { canCutOnTool: () => cutOnTool && deps.isMirrorToolAvailable!(sessionId) } : {}),
    initialSawText: rec.sawTextBefore(from), useCodeWrapper, usage: rec, resolvedFullArgs: resolved, resolvedThoughts,
    mediaBaseUrl: deps.getMediaBaseUrl?.() ?? undefined, goalContext,
    ...(deps.sessionGoal && sessionId ? {
      resolveGoalContext: () => {
        const live = deps.sessionGoal!(sessionId)
        return live === undefined ? (goalContext ?? null) : live === null ? null : { goalId: live.goalId, revision: live.revision }
      },
    } : {}),
    supportsGoalUpdate: tools.goalUpdate, supportsPlanExit: tools.planExit, supportsAskUser: tools.askUser,
    compactionNotice: from === 0 ? compactionNotice : undefined,
  })
  let abortedLocally = false
  const onAbort = () => {
    if (abortedLocally) return
    abortedLocally = true; rec.markAbortRequested(); rec.requestAbort?.()
    if (!queue.yieldedFinish) {
      if (!mapper.isFinished) {
        for (const ch of mapper.emitFailure('aborted', 'ABORTED', 'aborted by caller')) queue.push(ch)
      } else {
        queue.dropUnconsumedFinish()
        queue.push({ type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'aborted by caller' } } })
      }
    }
    queue.close()
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted) onAbort()
  void (async () => {
    let i = from
    const pendingThoughts = new Map<number, string>()
    try {
      for await (const ev of rec.eventsFrom(from)) {
        if (abortedLocally || signal?.aborted) break
        if (!skipDbEnrichment) {
          await resolveEventThought(rec, ev, i, resolvedThoughts, pendingThoughts)
          if (pendingThoughts.size > 0) await resolvePendingThoughts(rec, ev, resolvedThoughts, pendingThoughts)
          await resolveEventToolArgs(rec, ev, i, resolved)
        }
        if (abortedLocally || signal?.aborted) break
        for (const ch of mapper.map(ev, i)) queue.push(ch)
        i++
        if (mapper.isFinished) { rec.lastCutIndex = i - 1; break }
      }
      if (!mapper.isFinished && !abortedLocally && !signal?.aborted) {
        const f = rec.failureInfo
        const chunks = f !== null
          ? mapper.emitFailure(f.kind, f.code, f.message, f.retryAfterMs)
          : mapper.emitFailure('error', Err.INVALID_OUTPUT, 'agy stream ended without a result event')
        for (const ch of chunks) queue.push(ch)
      }
    } catch (err) {
      if (!abortedLocally && !signal?.aborted) {
        for (const ch of mapper.emitFailure('error', Err.PROCESS_EXIT, 'internal error: ' + brief(String(err)))) queue.push(ch)
      }
    }
    queue.close()
  })()
  try { yield* queue.drain() } finally { signal?.removeEventListener('abort', onAbort) }
}
