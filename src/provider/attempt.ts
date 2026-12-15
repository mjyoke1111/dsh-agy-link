import { readFileSync } from 'node:fs'
import { LlmError, type Message } from '@deepseek-ai/dsh-llm'
import type { BackgroundTurnObserver } from '../common/background-types.ts'
import { Err, isNonConsumableResultError, looksLikeTosViolation, type AgyEvent, type AgyTransportMode, type PluginConfig } from '../common/types.ts'
import type { AgyGenerateOptions } from '../common/protocol.ts'
import type { ManagedAccount, ModelFamily } from '../common/pool-types.ts'
import { buildOrchestratorSettingsObject, isOrchestratorModel, mergeOrchestratorIntoAgySettings } from '../common/orchestrator.ts'
import type { AccountPoolManager } from '../host/pool.ts'
import type { InterruptedSubagentRecord, SessionBinding, SessionStore } from '../host/sessions.ts'
import { conversationsDirFor, diffConversations, snapshotConversations, type DirSnapshot } from '../host/discovery.ts'
import type { RunRecording } from '../host/recording.ts'
import type { RunRegistry } from '../host/run-registry.ts'
import { StreamJsonParser } from '../host/parser.ts'
import { buildStreamInputLine, shouldUsePromptStdin, stripNulBytes, type RunningProcess } from '../host/runner.ts'
import { resolveModelSlug } from '../host/models.ts'
import { markRequestDone } from '../runtime/agy/reaper.ts'
import { SubagentTracker } from '../features/subagent/tracker.ts'
import { appendConversationEvent } from '../features/subagent/task-activity.ts'
import { bindingWatermarks } from './prompt-binding.ts'
import { createToolWatchdog } from './tool-watchdog.ts'
import type { PromptPlan } from './prompt.ts'
import { confirmedPrefix, type SystemWatermarks } from './system-budget.ts'
import { createAttemptSlot, type AttemptSlot } from './attempt-slot.ts'
export { createAttemptSlot, type AttemptSlot } from './attempt-slot.ts'
import type { SpawnLimiter } from './spawn-limiter.ts'
import { warnWatermarkDrop, type RunTelemetry } from './finalize.ts'
import { createLiveQuotaController, reportDirectToolQuota, type LiveQuotaFailoverState } from './quota-failover.ts'
import { trimToUtf8Bytes, utf8Bytes } from './prompt-text.ts'
import { promptBudgetBytes } from './prompt-budget.ts'

const RE_WS = /\s+/g, RE_CLAUDE_55 = /^claude-(?:sonnet|opus)-5-5$/

export function brief(s: string): string { const f = s.trim().replace(RE_WS, ' '); return f.length > 300 ? f.slice(0, 300) + '...' : f }

export interface AttemptDeps {
  acquire: (signal?: AbortSignal) => Promise<() => void>; pool?: AccountPoolManager; runs: RunRegistry; store: SessionStore
  log?: (msg: string) => void; onParser?: (parser: StreamJsonParser) => void; onRun?: (info: RunTelemetry) => void
  onAccountUsed?: (accountId: string, family: ModelFamily) => void; ensureFreshToken?: (account: ManagedAccount) => Promise<boolean>
  clearInFlightPrompt: (sessionKey: string, prompt: string) => void; registerActiveRun: (sessionKey: string, rec: RunRecording) => void
  unregisterActiveRun: (sessionKey: string, rec: RunRecording) => void; isSuperseded: (sessionKey: string, rec: RunRecording) => boolean
  noteNetworkFailure: (sessionKey: string) => number; clearNetworkStreak: (sessionKey: string) => void
  dropFailoverBudget: (sessionKey: string) => void; clearRateLimitFailover: (sessionKey: string) => void
  sharesSingleEgress: () => boolean; lastAccountSpawnTime: Map<string, number>; minSpawnIntervalMs: number
  spawnLimiter?: SpawnLimiter; runAcp?: (deps: AttemptDeps, input: AttemptInput, slot: AttemptSlot) => Promise<RunRecording | null>
  bindBridgeRoute?: (processRoute: string, stepRoute: string) => () => void
  onAcpModels?: (modelIds: readonly string[], accountId?: string) => void; agyVersion?: () => string | null
  resolveAgyVersion?: () => Promise<string | null>; backgroundObserver?: BackgroundTurnObserver
  appendAcpNotice?: (sessionKey: string, notice: AcpSessionNotice) => void
  noteAcpReport?: (sessionKey: string, text: string, seq: number) => void
  reinstallCredentialSlot?: (account: ManagedAccount) => boolean; hostOwnsMcpApproval?: (name: string) => boolean
  requestApproval?: (req: { sessionKey: string; toolName: string; callId?: string; reason?: string; signal?: AbortSignal }) => Promise<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'>
}

export interface AcpSessionNotice { kind: 'acp-reset' | 'acp-drain-aborted'; text: string }

export interface AttemptInput {
  systemWatermarks?: SystemWatermarks; freshPromptPlan?: () => Promise<PromptPlan>; bridgeRoute?: string
  cfg: PluginConfig; bin: string; permissionMode: PluginConfig['permissionMode']; sessionKey: string
  workspaceRoot: string; isAux: boolean; isBackgroundAux?: boolean; account: ManagedAccount | undefined
  prompt: string; model: string; activeModel: string; effort: string | undefined; addDirs: readonly string[]
  persistBinding: boolean; binding: SessionBinding | undefined; messages: readonly Message[]
  newlySentImageIds: readonly string[]; stagedImages?: readonly { path: string; mediaType: string }[]
  quotaModel?: string; avoidAccountIds?: readonly string[]; sessionAccountKey: string; family: ModelFamily
  signal: AbortSignal | undefined; agyOnEvent: ((ev: AgyEvent) => void) | undefined
  agent?: string; agySettings?: string; jsonSchema?: string; sandbox?: boolean; transport?: AgyTransportMode
  tokenRefreshedFor?: string; systemPromptAppend?: string
}

const serializeOpt = (v: string | Record<string, unknown> | undefined): string | undefined =>
  typeof v === 'string' ? (v.trim() || undefined) : (v && typeof v === 'object' ? JSON.stringify(v) : undefined)

export function resolveAttemptOverrides(options: AgyGenerateOptions, cfg: PluginConfig): Pick<AttemptInput, 'agent' | 'agySettings' | 'jsonSchema' | 'sandbox' | 'transport'> {
  const agent = typeof options.agyAgent === 'string' ? options.agyAgent.trim() : cfg.agent.trim()
  const agySettings = serializeOpt(options.agySettings) ?? serializeOpt(cfg.agySettings)
  const jsonSchema = serializeOpt(options.agyJsonSchema)
  return {
    ...(agent ? { agent } : {}), ...(agySettings !== undefined ? { agySettings } : {}), ...(jsonSchema !== undefined ? { jsonSchema } : {}),
    sandbox: options.agySandbox ?? cfg.sandbox, transport: options.agyTransport ?? cfg.transport,
  }
}

export function buildAgyArgs(opts: {
  prompt: string; model: string; effort?: string; conversationId?: string; permissionMode: PluginConfig['permissionMode']
  timeoutMs: number; extraArgs: readonly string[]; addDirs?: readonly string[]; printTimeoutMinutes?: number
  promptViaStdin?: boolean; sandbox?: boolean; agent?: string; agySettings?: string; jsonSchema?: string
}): string[] {
  const ptMins = opts.printTimeoutMinutes ?? Math.max(1, Math.ceil(opts.timeoutMs / 60_000))
  const args: string[] = ['--output-format', 'stream-json', '--print-timeout', ptMins + 'm']
  if (opts.permissionMode === 'skip') args.push('--dangerously-skip-permissions')
  else args.push('--mode', opts.permissionMode)
  if (opts.sandbox === true) args.push('--sandbox')
  if (opts.agent?.trim()) args.push('--agent', opts.agent.trim())
  if (opts.agySettings?.trim()) args.push('--settings', opts.agySettings.trim())
  if (opts.jsonSchema?.trim()) args.push('--json-schema', opts.jsonSchema.trim())
  const effectiveModel = resolveModelSlug(opts.model)
  if (effectiveModel !== '') args.push('--model', effectiveModel)
  const lower = effectiveModel.toLowerCase()
  if ((effectiveModel === '' || lower.startsWith('gemini') || lower.startsWith('argon') || RE_CLAUDE_55.test(lower)) && opts.effort) args.push('--effort', opts.effort)
  if (opts.conversationId) args.push('--conversation', opts.conversationId)
  for (const d of opts.addDirs ?? []) args.push('--add-dir', d)
  args.push(...opts.extraArgs)
  if (opts.promptViaStdin) args.push('--input-format', 'stream-json')
  else args.push('-p', opts.prompt)
  return args
}

export interface SpawnPlan { prompt: string; args: string[]; stdinPayload: string | undefined }

export function sanitizeAndTrimPrompt(rawPrompt: string, cfg: PluginConfig, log: ((msg: string) => void) | undefined): string {
  const prompt = stripNulBytes(rawPrompt), budget = promptBudgetBytes(cfg), bytes = utf8Bytes(prompt)
  if (bytes > budget) { log?.(`prompt is ${bytes} B (> prompt budget ${budget} B) — trimming the tail`); return trimToUtf8Bytes(prompt, budget) }
  return prompt
}

export function buildSpawnArgs(input: AttemptInput, printTimeoutMinutes: number, log: ((msg: string) => void) | undefined): SpawnPlan {
  const prompt = sanitizeAndTrimPrompt(input.prompt, input.cfg, log)
  const conversationId = input.persistBinding && input.binding ? input.binding.conversationId : undefined
  const effectiveAgySettings = resolveEffectiveAgySettings(input)
  const mergedAddDirs = Array.from(new Set([...input.addDirs, ...(input.cfg.addDirs ?? [])].map((d) => d.trim()).filter(Boolean)))
  const agent = (input.agent ?? input.cfg.agent).trim(), schema = input.jsonSchema?.trim() ?? ''
  const base = {
    prompt, model: input.activeModel || input.cfg.defaultModel, permissionMode: input.permissionMode, timeoutMs: input.cfg.timeoutMs,
    printTimeoutMinutes, extraArgs: input.cfg.extraArgs, addDirs: mergedAddDirs, sandbox: input.sandbox ?? input.cfg.sandbox,
    ...(input.effort === undefined ? {} : { effort: input.effort }), ...(conversationId === undefined ? {} : { conversationId }),
    ...(agent ? { agent } : {}), ...(effectiveAgySettings !== undefined ? { agySettings: effectiveAgySettings } : {}), ...(schema ? { jsonSchema: schema } : {}),
  }
  const argsBase = buildAgyArgs(base), viaStdin = shouldUsePromptStdin(argsBase)
  return { prompt, args: viaStdin ? buildAgyArgs({ ...base, promptViaStdin: true }) : argsBase, stdinPayload: viaStdin ? buildStreamInputLine(prompt) : undefined }
}

export function resolveEffectiveAgySettings(
  input: Pick<AttemptInput, 'activeModel' | 'agySettings' | 'cfg'>,
  effortsForModel?: (modelId: string) => readonly string[] | null | undefined,
): string | undefined {
  const base = (input.agySettings ?? input.cfg.agySettings).trim()
  const effectiveModel = resolveModelSlug(input.activeModel || input.cfg.defaultModel)
  const orchestrator = isOrchestratorModel(effectiveModel) ? buildOrchestratorSettingsObject(input.cfg, effortsForModel) : undefined
  return mergeOrchestratorIntoAgySettings(base || undefined, orchestrator, (fp) => readFileSync(fp, 'utf8'))
}

export function orchestratorSettingsCoveredByAcp(input: Pick<AttemptInput, 'activeModel' | 'agySettings' | 'cfg'>): boolean {
  if ((input.agySettings ?? input.cfg.agySettings).trim() !== '') return false
  return isOrchestratorModel(resolveModelSlug(input.activeModel || input.cfg.defaultModel)) && buildOrchestratorSettingsObject(input.cfg) !== undefined
}

export interface AttemptRecorder {
  rec: RunRecording; parser: StreamJsonParser; conversationsDir: string; before: DirSnapshot; streamCid: string | null
  printTimeoutMinutes: number; maxTurnMs?: number | undefined
  attachProcess: (proc: RunningProcess) => void; startTracker?: () => void; setTrackerSession?: (sessionKey: string) => void
  feedLine: (line: string, onEvent: ((ev: AgyEvent) => void) | undefined, onFirstEvent: (() => void) | undefined) => void
  drain: (onEvent: ((ev: AgyEvent) => void) | undefined) => void; flushTracker: () => void; stop: () => void; activeSubagents?: () => InterruptedSubagentRecord[]
  quotaFailover: () => LiveQuotaFailoverState | null; cooledInLiveFamilies: () => ReadonlySet<ModelFamily>
  conversationId: () => string | null
}

function resolveFallbackConversationId(before: DirSnapshot, dir: string, log: ((msg: string) => void) | undefined, logged: { done: boolean }): string | null {
  const outcome = diffConversations(before, dir)
  if (outcome.ambiguous && !logged.done) { logged.done = true; log?.('[discovery] multiple new conversation dbs detected; refusing to guess which one is this run') }
  return outcome.conversationId
}

export function createAttemptRecorder(
  deps: AttemptDeps, cfg: PluginConfig, account: ManagedAccount | undefined, initialConversationId?: string,
  trackSubagents = true, quotaCtx?: { family: ModelFamily; activeModel: string }, isBackgroundAux = false,
): AttemptRecorder {
  const rec = deps.runs.create()
  rec.accountHome = account?.dir || undefined; rec.accountId = account?.id; rec.family = quotaCtx?.family
  const conversationsDir = conversationsDirFor(rec.accountHome), before = snapshotConversations(conversationsDir)
  const parser = new StreamJsonParser(); deps.onParser?.(parser)
  const watchdog = createToolWatchdog(deps.log, cfg, isBackgroundAux ? { isBackgroundAux: true } : undefined)
  let attachedProc: RunningProcess | null = null, pendingQuotaKill = false
  const quotaCtrl = quotaCtx ? createLiveQuotaController({
    pool: deps.pool, account, inputFamily: quotaCtx.family, activeModel: quotaCtx.activeModel,
    emitNotice: (stepKey, text) => rec.append({ kind: 'step', stepKey, stepKind: 'subagent', text, raw: {} }),
    onTriggerKill: () => { if (attachedProc) attachedProc.kill('quota'); else pendingQuotaKill = true },
  }) : null
  const tracker = trackSubagents ? new SubagentTracker({
    conversationId: initialConversationId, resumed: Boolean(initialConversationId), accountHome: rec.accountHome, log: deps.log,
    onEvent: (ev) => appendConversationEvent(rec, ev), ...(quotaCtrl ? { onQuotaExhausted: (info) => quotaCtrl.handleQuotaExhausted(info) } : {}),
    noteActivity: () => watchdog.markEvent(),
  }) : undefined
  const noteResult = (ev: { conversationId: string }): void => {
    if (cfg.agyReaper) markRequestDone(attachedProc?.child.pid)
    if (ev.conversationId !== '') { state.streamCid = ev.conversationId; tracker?.setConversationId(ev.conversationId) }
  }
  const emitSafe = (onEvent: ((ev: AgyEvent) => void) | undefined, ev: AgyEvent): void => { if (typeof onEvent === 'function') { try { onEvent(ev) } catch {} } }
  const loggedAmbiguousCid = { done: false }
  const state: AttemptRecorder = {
    rec, parser, conversationsDir, before, streamCid: initialConversationId ?? null,
    printTimeoutMinutes: watchdog.printTimeoutMinutes, maxTurnMs: watchdog.maxTurnMs,
    attachProcess: (proc) => {
      attachedProc = proc; watchdog.attach(proc); tracker?.start()
      if (pendingQuotaKill) proc.kill('quota')
      void proc.outcome.finally(() => tracker?.stop())
    },
    startTracker: () => { tracker?.start() },
    setTrackerSession: (sessionKey) => { tracker?.setSessionKey(sessionKey) },
    feedLine: (line, onEvent, onFirstEvent) => {
      watchdog.markEvent(); onFirstEvent?.()
      for (const ev of parser.feed(line + '\n')) {
        if (ev.kind === 'init' && ev.conversationId) { state.streamCid = ev.conversationId; tracker?.setConversationId(ev.conversationId) }
        if (ev.kind === 'result') noteResult(ev)
        watchdog.trackStep(ev); rec.append(ev); reportDirectToolQuota(quotaCtrl, ev); emitSafe(onEvent, ev)
      }
    },
    drain: (onEvent) => { for (const ev of parser.flush()) { if (ev.kind === 'result') noteResult(ev); rec.append(ev); emitSafe(onEvent, ev) } },
    flushTracker: () => { tracker?.flush() }, stop: () => { watchdog.stop(); tracker?.stop() }, activeSubagents: () => tracker?.activeSubagents() ?? [],
    quotaFailover: () => quotaCtrl?.failoverState() ?? null,
    cooledInLiveFamilies: () => quotaCtrl?.cooledFamilies() ?? new Set<ModelFamily>(),
    conversationId: () => state.streamCid ?? resolveFallbackConversationId(before, conversationsDir, deps.log, loggedAmbiguousCid),
  }
  return state
}

export function abortableDelay(ms: number, signal: AbortSignal | undefined, abortedMessage: string): Promise<void> {
  if (signal?.aborted) return Promise.reject(new LlmError(abortedMessage, Err.AGY_ERROR))
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(new LlmError(abortedMessage, Err.AGY_ERROR)) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export async function waitForRunSettle(run: { isSettled: boolean }, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) { if (run.isSettled) return true; await new Promise((r) => setTimeout(r, 50)) }
  return run.isSettled
}

export function persistBindingOnResult(deps: AttemptDeps, input: AttemptInput, recorder: AttemptRecorder, ev: AgyEvent): void {
  if (ev.kind !== 'result' || !ev.ok || looksLikeTosViolation(ev.response) || isNonConsumableResultError(ev.ok, ev.error, ev.response) || !input.persistBinding || !input.sessionAccountKey || deps.isSuperseded(input.sessionKey, recorder.rec)) return
  const finalId = ev.conversationId || recorder.streamCid || input.binding?.conversationId
  if (!finalId) return
  const prevCount = Math.max(input.binding?.lastMessageCount ?? 0, deps.store.get(input.sessionAccountKey)?.lastMessageCount ?? 0)
  warnWatermarkDrop({ ...(deps.log ? { log: deps.log } : {}), source: 'persistBindingOnResult', key: input.sessionAccountKey, conversationId: finalId, previousCount: prevCount, nextCount: input.messages.length, messages: input.messages })
  const mergedImages = input.binding?.sentImageIds || input.newlySentImageIds.length > 0 ? [...new Set([...(input.binding?.sentImageIds ?? []), ...input.newlySentImageIds])] : undefined
  const resolvedCwd = input.binding?.cwd || input.workspaceRoot
  const watermarkBaseline = input.binding === undefined || input.binding.conversationId === finalId ? prevCount : 0
  deps.store.set(input.sessionAccountKey, {
    conversationId: finalId, lastMessageCount: Math.max(watermarkBaseline, input.messages.length),
    ...bindingWatermarks(input.messages, input.binding), updatedAt: Date.now(), model: input.activeModel,
    ...confirmedPrefix(input.binding, finalId),
    lastInputTokens: input.binding?.conversationId === finalId ? input.binding.lastInputTokens : undefined,
    ...(mergedImages?.length ? { sentImageIds: mergedImages } : {}), ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
  })
}
