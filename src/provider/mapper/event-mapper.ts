import type { LlmFailure, StreamChunk } from '@deepseek-ai/dsh-llm'
import { isAgyFailureBanner, isAgyQuotaBannerLine, isNonConsumableResultError, type AgyEvent, type RawUsage } from '../../common/types.ts'
import { type CompactionNotice, renderCompactionMarker } from '../../common/compaction.ts'
import { buildGoalCompleteToolCallBlock, buildPlanExitToolCallBlock, type GoalContext, type HostToolSupport } from '../../host/dsh-goal.ts'
import { askSynthesisChunks, isAcpAskStep, type AskStepLike } from '../../host/dsh-ask.ts'
import { composeThinkingText } from './thoughts.ts'
import { splitPendingEmbedFragment, splitPendingMarkdownLink, splitPendingWarn, stripQuotaBannerLines, suffixDelta } from './text.ts'
import { formatAssistantText } from './text-format.ts'
import { buildToolCallBlock } from './tool-block.ts'
import { usageFromRaw } from './usage.ts'
import type { ToolCallState } from './tool-calls.ts'
import { formatRunningToolFallback } from './running-tool-fallback.ts'

const RE_MEDIA_TAIL = /\/media\/?$/
const RE_INFRA_FAST = /failed to |plan model not specified|proxyconnect/i
const COMPLETED_TOOL_STATES = new Set(['DONE', 'ERROR', 'CANCELED', 'CANCELLED', 'RUNNING'])
const EMPTY_CHUNKS: readonly StreamChunk[] = []

export interface EventMapperOptions {
  runId: string; cutOnTool: boolean; canCutOnTool?: () => boolean; initialSawText?: boolean; useCodeWrapper?: boolean
  usage?: {
    noteStepUsage(raw: RawUsage, stepKey?: string): void; finalUsage(resultRaw: RawUsage): RawUsage
    consumeSpanUsage?(resultRaw?: RawUsage): RawUsage | null; zeroDeltaUsageForCut?(): RawUsage | null
  }
  fullArgsAt?: (eventIndex: number) => Promise<Record<string, unknown> | null>
  resolvedFullArgs?: ReadonlyMap<number, Record<string, unknown>>; resolvedThoughts?: ReadonlyMap<number, string>
  mediaBaseUrl?: string; goalContext?: GoalContext | null; resolveGoalContext?: () => GoalContext | null
  supportsGoalUpdate?: HostToolSupport; supportsPlanExit?: HostToolSupport; supportsAskUser?: HostToolSupport
  compactionNotice?: CompactionNotice
}

const hasUsageKeys = (u: RawUsage | null | undefined): u is RawUsage => {
  if (!u) return false
  for (const _ in u) return true
  return false
}

export class EventMapper {
  private blockIdx = 0
  private openType: 'text' | 'reasoning' | null = null
  private openAcc = ''
  private emittedByKey: Map<string, string> | null = null
  private announcedTools: Set<string> | null = null
  private thinkingAnnounced: Set<string> | null = null
  private bannerOnlyShown: Set<string> | null = null
  private bannerOnlyIndices: Map<string, number> | null = null
  private toolCallStates: Map<string, ToolCallState> | null = null
  private sawTextStep: boolean
  private finished = false
  private totalTextOutput = ''
  private pendingEmbedFrag = ''
  private pendingLinkFrag = ''
  private pendingWarnFrag = ''
  private emittedCompactionNotice = false
  private lastToolStep: AskStepLike | null = null
  private readonly embedBaseUrl: string | undefined
  private readonly hasMedia: boolean
  private readonly trackPlanText: boolean
  private fastReady: boolean

  constructor(private readonly opts: EventMapperOptions) {
    this.sawTextStep = opts?.initialSawText === true
    this.hasMedia = Boolean(opts?.mediaBaseUrl)
    this.embedBaseUrl = opts?.mediaBaseUrl ? opts.mediaBaseUrl.replace(RE_MEDIA_TAIL, '/embed') : undefined
    this.trackPlanText = Boolean(opts?.supportsPlanExit)
    this.fastReady = !opts?.compactionNotice && !this.hasMedia && !this.trackPlanText
  }

  get isFinished(): boolean { return this.finished }

  private syncFast(): void {
    this.fastReady = !this.finished && !this.hasMedia && !this.trackPlanText
      && (!this.opts?.compactionNotice || this.emittedCompactionNotice)
      && (!this.bannerOnlyShown || this.bannerOnlyShown.size === 0)
      && !this.pendingWarnFrag && !this.pendingLinkFrag && !this.pendingEmbedFrag
  }

  private fmt(raw: string): string {
    if (!raw || (raw.length < 70 && raw.indexOf('<') < 0 && raw.indexOf(':') < 0 && raw.indexOf('\u26a0') < 0 && (!this.hasMedia || raw.indexOf('![') < 0))) return raw
    return formatAssistantText(raw, this.opts.mediaBaseUrl, this.embedBaseUrl)
  }

  private pushDelta(out: StreamChunk[], type: 'text' | 'reasoning', delta: string): void {
    if (!delta) return
    this.ensureBlock(out, type)
    this.openAcc += delta
    if (type === 'text') {
      if (this.trackPlanText) this.totalTextOutput += delta
      out.push({ type: 'text-delta', index: this.blockIdx, text: delta })
    } else {
      out.push({ type: 'reasoning-delta', index: this.blockIdx, text: delta })
    }
  }

  private flushTextPending(out: StreamChunk[]): void {
    if (this.pendingWarnFrag) {
      const raw = this.pendingWarnFrag; this.pendingWarnFrag = ''
      if (!isAgyQuotaBannerLine(raw) && !isAgyFailureBanner(raw)) { this.sawTextStep = true; this.pushDelta(out, 'text', this.fmt(raw)) }
    }
    if (this.pendingLinkFrag) { const tail = this.pendingLinkFrag; this.pendingLinkFrag = ''; this.pushDelta(out, 'text', this.fmt(tail)) }
    if (this.pendingEmbedFrag) { const raw = this.pendingEmbedFrag; this.pendingEmbedFrag = ''; this.pushDelta(out, 'text', this.fmt(raw)) }
    this.syncFast()
  }

  private ensureBlock(out: StreamChunk[], type: 'text' | 'reasoning'): void {
    if (this.openType === type) return
    if (this.openType === 'text') this.flushTextPending(out)
    this.closeOpen(out)
    this.openType = type; this.openAcc = ''
    out.push({ type: 'block-start', index: this.blockIdx, blockType: type })
  }

  private closeOpen(out: StreamChunk[]): void {
    if (this.openType === null) return
    out.push({ type: 'block-end', index: this.blockIdx, block: { type: this.openType, text: this.openAcc } })
    this.blockIdx++; this.openType = null; this.openAcc = ''
  }

  private emitThinking(out: StreamChunk[], stepKey: string, absIndex: number, thoughtTokens: number, allowBannerOnly = false): void {
    const text = this.opts.resolvedThoughts?.get(absIndex)
    const hasText = text !== undefined && text.trim() !== ''
    if (!hasText && !allowBannerOnly) return
    const bannerShown = this.bannerOnlyShown?.has(stepKey) === true
    if (hasText) { this.bannerOnlyShown?.delete(stepKey); this.bannerOnlyIndices?.delete(stepKey) }
    else (this.bannerOnlyIndices ??= new Map()).set(stepKey, absIndex)
    this.syncFast()
    this.pushDelta(out, 'reasoning', composeThinkingText(thoughtTokens, text, bannerShown))
  }

  private flushBannerOnlyThoughts(out: StreamChunk[]): void {
    if (!this.bannerOnlyShown?.size || !this.bannerOnlyIndices) return
    for (const [stepKey, absIdx] of Array.from(this.bannerOnlyIndices.entries())) {
      if (!this.bannerOnlyShown.has(stepKey)) continue
      const text = this.opts.resolvedThoughts?.get(absIdx)
      if (text !== undefined && text.trim() !== '') { this.emitThinking(out, stepKey, absIdx, 0); this.bannerOnlyIndices.delete(stepKey) }
    }
  }

  private mapTextStep(out: StreamChunk[], ev: Extract<AgyEvent, { kind: 'step' }>, absIndex: number): void {
    const thoughtTokens = ev.usage?.thinking_tokens ?? 0
    const emitted = this.emittedByKey ??= new Map()
    const announced = this.thinkingAnnounced ??= new Set()
    const stepTextEmitted = (emitted.get(ev.stepKey) ?? '') !== ''
    const dbThought = this.opts.resolvedThoughts?.get(absIndex)
    const hasRealThought = dbThought !== undefined && dbThought.trim() !== ''
    if (hasRealThought && !stepTextEmitted && !announced.has(ev.stepKey)) {
      announced.add(ev.stepKey); this.emitThinking(out, ev.stepKey, absIndex, thoughtTokens)
    }
    const deferred = hasRealThought && stepTextEmitted && !announced.has(ev.stepKey)
    if (ev.text === '' && !ev.fragment) {
      if (deferred) { announced.add(ev.stepKey); this.emitThinking(out, ev.stepKey, absIndex, thoughtTokens) }
      else if (!this.sawTextStep && thoughtTokens > 0 && !announced.has(ev.stepKey)) {
        (this.bannerOnlyShown ??= new Set()).add(ev.stepKey); this.emitThinking(out, ev.stepKey, absIndex, thoughtTokens, true)
      }
      return
    }
    if (!hasRealThought && !this.sawTextStep && thoughtTokens > 0 && !announced.has(ev.stepKey)) {
      (this.bannerOnlyShown ??= new Set()).add(ev.stepKey); this.emitThinking(out, ev.stepKey, absIndex, thoughtTokens, true)
    }
    if (ev.fragment === true) {
      const t = ev.text
      if (!this.pendingWarnFrag && !this.pendingEmbedFrag && !this.pendingLinkFrag && t !== ''
        && t.length < 70 && t.indexOf('\u26a0') < 0 && t.indexOf('<') < 0 && t.indexOf('](') < 0 && t.indexOf(':') < 0
        && (!this.hasMedia || t.indexOf('![') < 0) && (t.length < 12 || !RE_INFRA_FAST.test(t))) {
        this.sawTextStep = true
        emitted.set(ev.stepKey, (emitted.get(ev.stepKey) ?? '') + t)
        this.pushDelta(out, 'text', t)
      } else {
        const w = splitPendingWarn(this.pendingWarnFrag + t); this.pendingWarnFrag = w.pending
        const stripped = stripQuotaBannerLines(w.ready)
        if (stripped !== '' || this.pendingEmbedFrag !== '') {
          const e = splitPendingEmbedFragment(this.pendingEmbedFrag + stripped); this.pendingEmbedFrag = e.pending
          const l = splitPendingMarkdownLink(this.pendingLinkFrag + e.ready); this.pendingLinkFrag = l.pending
          if (l.ready !== '') {
            this.sawTextStep = true
            const processed = this.fmt(l.ready)
            emitted.set(ev.stepKey, (emitted.get(ev.stepKey) ?? '') + processed)
            this.pushDelta(out, 'text', processed)
          }
        }
        this.syncFast()
      }
    } else {
      const cleaned = stripQuotaBannerLines(ev.text)
      if (cleaned !== '') {
        this.sawTextStep = true
        const processed = this.fmt(cleaned)
        const delta = suffixDelta(emitted.get(ev.stepKey) ?? '', processed)
        emitted.set(ev.stepKey, processed)
        this.pushDelta(out, 'text', delta)
      }
    }
    if (deferred) { announced.add(ev.stepKey); this.emitThinking(out, ev.stepKey, absIndex, thoughtTokens) }
  }

  private mapToolStep(out: StreamChunk[], ev: Extract<AgyEvent, { kind: 'step' }>, absIndex: number): void {
    const tool = ev.tool!
    this.lastToolStep = ev
    if (!(ev.state !== undefined ? COMPLETED_TOOL_STATES.has(ev.state) : (tool.output !== undefined || tool.error !== undefined))) return
    if (ev.state === 'RUNNING' && !tool.output) tool.output = ev.text !== '' ? ev.text : formatRunningToolFallback(tool.name, tool.args)
    const tools = this.announcedTools ??= new Set()
    if (tools.has(ev.stepKey)) return
    tools.add(ev.stepKey)
    if ((this.opts.supportsAskUser && isAcpAskStep(ev)) || !(this.opts.cutOnTool && (this.opts.canCutOnTool ? this.opts.canCutOnTool() : true))) return
    this.flushBannerOnlyThoughts(out); this.flushTextPending(out); this.closeOpen(out)
    const block = buildToolCallBlock({
      runId: this.opts.runId, absIndex, toolName: tool.name, args: tool.args,
      resolvedFullArgs: this.opts.resolvedFullArgs?.get(absIndex), useCodeWrapper: this.opts.useCodeWrapper === true,
      blockIdx: this.blockIdx, toolCallStates: this.toolCallStates ??= new Map(),
      finalUsage: () => (this.opts.usage?.consumeSpanUsage ? this.opts.usage.consumeSpanUsage() : this.opts.usage?.finalUsage({})),
      zeroDeltaUsage: () => this.opts.usage?.zeroDeltaUsageForCut?.(),
    })
    out.push(...block.chunks); this.blockIdx = block.nextBlockIdx; this.finished = true; this.fastReady = false
  }

  private finish(out: StreamChunk[], kind: 'stop' | 'tool-calls', conversationId: string, extra?: StreamChunk[]): void {
    if (extra) { out.push(...extra); this.blockIdx++ }
    out.push({ type: 'finish', reason: { kind }, ...(conversationId !== '' ? { replayState: { response: { conversationId } } } : {}) })
    this.finished = true; this.fastReady = false
  }

  private mapResult(out: StreamChunk[], ev: Extract<AgyEvent, { kind: 'result' }>): void {
    if (isNonConsumableResultError(ev.ok, ev.error, ev.response)) return
    this.flushBannerOnlyThoughts(out); this.flushTextPending(out)
    if (!ev.ok) {
      if (ev.response === '') return
      if (!this.sawTextStep) this.pushDelta(out, 'text', this.fmt(ev.response))
      if (ev.error) this.pushDelta(out, 'reasoning', `[agy finished with error] ${ev.error}\n`)
    } else if (!this.sawTextStep && ev.response !== '') {
      this.pushDelta(out, 'text', this.fmt(ev.response))
    }
    this.closeOpen(out)
    const resultUsage = this.opts.usage?.consumeSpanUsage ? this.opts.usage.consumeSpanUsage(ev.usage) : (this.opts.usage?.finalUsage(ev.usage) ?? ev.usage)
    if (hasUsageKeys(resultUsage)) out.push({ type: 'usage', usage: usageFromRaw(resultUsage) })
    const ask = askSynthesisChunks(this.opts.supportsAskUser, this.lastToolStep, this.blockIdx)
    if (ask !== null) { this.finish(out, 'tool-calls', ev.conversationId, ask); return }
    const activeGoal = this.opts.goalContext?.goalId ? (this.opts.resolveGoalContext ? this.opts.resolveGoalContext() : this.opts.goalContext) : null
    if (this.opts.supportsGoalUpdate && activeGoal?.goalId) {
      this.finish(out, 'tool-calls', ev.conversationId, buildGoalCompleteToolCallBlock(activeGoal, this.blockIdx, this.opts.supportsGoalUpdate === 'run_code' ? 'run_code' : 'direct'))
      return
    }
    if (this.opts.supportsPlanExit && this.totalTextOutput.trim() !== '') {
      this.finish(out, 'tool-calls', ev.conversationId, buildPlanExitToolCallBlock(this.totalTextOutput, this.blockIdx, this.opts.supportsPlanExit === 'run_code' ? 'run_code' : 'direct'))
      return
    }
    this.finish(out, 'stop', ev.conversationId)
  }

  private mapSlow(ev: AgyEvent, absIndex: number): Iterable<StreamChunk> {
    if (this.finished || ev.kind === 'init' || ev.kind === 'garbage') return EMPTY_CHUNKS
    const out: StreamChunk[] = []
    if (this.opts.compactionNotice && !this.emittedCompactionNotice) {
      this.emittedCompactionNotice = true; this.syncFast()
      this.pushDelta(out, 'text', renderCompactionMarker(this.opts.compactionNotice)); this.closeOpen(out)
    }
    this.flushBannerOnlyThoughts(out)
    if (ev.kind === 'step') {
      if (ev.usage) this.opts.usage?.noteStepUsage(ev.usage, ev.stepKey)
      if (ev.stepKind === 'text') this.mapTextStep(out, ev, absIndex)
      else if (ev.stepKind === 'thinking' || ev.stepKind === 'subagent') {
        if (ev.stepKind === 'subagent' && (ev.text.startsWith('[Background task · ') || ev.text.startsWith('[后台任务 · '))) return out
        const emitted = this.emittedByKey ??= new Map(), prev = emitted.get(ev.stepKey) ?? ''
        const dbThought = ev.stepKind === 'thinking' ? this.opts.resolvedThoughts?.get(absIndex) : undefined
        const nextText = dbThought && dbThought.trim() !== '' ? dbThought : ev.text
        emitted.set(ev.stepKey, nextText)
        const banner = ev.stepKind === 'subagent' && prev === '' && !ev.text.startsWith('[') ? '[agy subagent] ' : ''
        this.pushDelta(out, 'reasoning', banner + suffixDelta(prev, nextText))
      } else if (ev.stepKind === 'tool' && ev.tool) this.mapToolStep(out, ev, absIndex)
      return out
    }
    const rawKind = (ev as { kind: string }).kind
    if (rawKind === 'thought' || rawKind === 'text') {
      const raw = (ev as { text?: string }).text ?? ''
      const delta = rawKind === 'text' ? this.fmt(raw) : raw
      if (delta) { if (rawKind === 'text') this.sawTextStep = true; this.pushDelta(out, rawKind === 'text' ? 'text' : 'reasoning', delta) }
      return out
    }
    this.mapResult(out, ev)
    return out
  }

  private emitFast(target: 'text' | 'reasoning', dt: 'text-delta' | 'reasoning-delta', d: string): StreamChunk[] {
    const cur = this.openType
    if (cur === target) { this.openAcc += d; return [{ type: dt, index: this.blockIdx, text: d }] }
    if (cur === null) {
      this.openType = target; this.openAcc = d
      return [{ type: 'block-start', index: this.blockIdx, blockType: target }, { type: dt, index: this.blockIdx, text: d }]
    }
    const pi = this.blockIdx, ni = pi + 1, pb = { type: cur, text: this.openAcc }
    this.blockIdx = ni; this.openType = target; this.openAcc = d
    return [{ type: 'block-end', index: pi, block: pb }, { type: 'block-start', index: ni, blockType: target }, { type: dt, index: ni, text: d }]
  }

  private mapStepFast(se: Extract<AgyEvent, { kind: 'step' }>, absIndex: number): Iterable<StreamChunk> {
    if (!se.usage && !this.opts.resolvedThoughts) {
      if (se.stepKind === 'text' && se.fragment === true) {
        const t = se.text
        if (t !== '' && t.length < 70 && t.indexOf('\u26a0') < 0 && t.indexOf('<') < 0 && t.indexOf('](') < 0 && t.indexOf(':') < 0 && (t.length < 12 || !RE_INFRA_FAST.test(t))) {
          this.sawTextStep = true
          const em = this.emittedByKey ??= new Map()
          em.set(se.stepKey, (em.get(se.stepKey) ?? '') + t)
          return this.emitFast('text', 'text-delta', t)
        }
      } else if (se.stepKind === 'thinking') {
        const em = this.emittedByKey ??= new Map(), prev = em.get(se.stepKey) ?? ''
        em.set(se.stepKey, se.text)
        const d = suffixDelta(prev, se.text)
        return d ? this.emitFast('reasoning', 'reasoning-delta', d) : EMPTY_CHUNKS
      }
    }
    return this.mapSlow(se, absIndex)
  }

  map(ev: AgyEvent, absIndex: number): Iterable<StreamChunk> {
    if (this.fastReady) {
      const k = (ev as { kind: string }).kind
      if (k === 'thought') {
        const d = (ev as { text?: string }).text
        return d ? this.emitFast('reasoning', 'reasoning-delta', d) : EMPTY_CHUNKS
      }
      if (k === 'text') {
        const d = (ev as { text?: string }).text
        if (!d) return EMPTY_CHUNKS
        if (d.length >= 70 || d.indexOf('<') >= 0 || d.indexOf(':') >= 0 || d.indexOf('\u26a0') >= 0) return this.mapSlow(ev, absIndex)
        this.sawTextStep = true
        return this.emitFast('text', 'text-delta', d)
      }
      if (k === 'step') return this.mapStepFast(ev as Extract<AgyEvent, { kind: 'step' }>, absIndex)
    }
    return this.mapSlow(ev, absIndex)
  }

  emitFailure(kind: 'error' | 'aborted', code: string, message: string, retryAfterMs?: number): Iterable<StreamChunk> {
    if (this.finished) return EMPTY_CHUNKS
    const out: StreamChunk[] = []
    this.flushTextPending(out); this.closeOpen(out)
    const tracked = this.opts.usage?.consumeSpanUsage ? this.opts.usage.consumeSpanUsage() : this.opts.usage?.finalUsage({})
    if (hasUsageKeys(tracked)) out.push({ type: 'usage', usage: usageFromRaw(tracked) })
    const failure: LlmFailure = {
      message, code,
      ...(retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? { providerRetryAfterMs: Math.trunc(retryAfterMs) } : {}),
    }
    out.push({ type: 'finish', reason: kind === 'error' ? { kind: 'error', failure } : { kind: 'aborted', failure } })
    this.finished = true; this.fastReady = false
    return out
  }
}
