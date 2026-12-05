import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { sleepWithAbort, transientRetryDelayMs, type AgyEvent, type PluginConfig } from '../common/types.ts'
import { modelFamilyOf, type ManagedAccount, type ModelFamily } from '../common/pool-types.ts'
import { readTextCached } from '../common/fast-io.ts'
import { buildOrchestratorSettingsObject, isOrchestratorModel, mergeOrchestratorIntoAgySettings } from '../common/orchestrator.ts'
import { parsePrintTimeoutMinutes } from '../common/config.ts'
import { supportsSshIsolation } from '../runtime/agy/env.ts'
import { buildAgyEnv } from '../runtime/net/account-env.ts'
import { parseEffortUnsupported, sameModelId } from '../provider/effort-policy.ts'
import type { AccountPoolManager } from './pool.ts'
import { AbortedWaitError, SlotUnavailableError, WaitTimeoutError, acquireCredentialSlot } from './credential-slot.ts'
import { detectSystemProxy } from './wincred.ts'
import { StreamJsonParser } from './parser.ts'
import { ensureIsolatedKeychain, startAgyProcess, buildStreamInputLine, shouldUsePromptStdin, stripNulBytes } from './runner.ts'
import { settleRunFailure, settleSlotUnavailable } from './run-settlement.ts'
import { resolveModelSlug } from './models.ts'

const INLINE_MAX_BYTES = 256 * 1024
const SENSITIVE_INLINE_RE = /(?:^|[/\\])(?:\.env(?:\.[^/\\]+)?|antigravity-oauth-token|\.primary-credential\.json|id_rsa|id_ed25519)(?:$|[/\\])/i

function truncateUtf8(buf: Buffer, max: number): Buffer {
  if (buf.length <= max) return buf
  let end = max, i = end - 1, back = 0
  while (i >= 0 && (buf[i]! & 0xc0) === 0x80 && back < 3) { i--; back++ }
  if (i >= 0) { const lead = buf[i]!, need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1; if (i + need > end) end = i }
  return buf.subarray(0, end)
}

function looksTextual(head: string): boolean {
  if (!head) return true
  let suspicious = 0, n = Math.min(head.length, 2000)
  for (let i = 0; i < n; i++) { const c = head.charCodeAt(i); if (c === 0 || (c < 9 && c !== 0) || (c > 13 && c < 32)) suspicious++ }
  return suspicious / n < 0.05
}

export async function inlineFiles(prompt: string, paths: readonly string[], cwd: string): Promise<string> {
  if (!paths.length) return prompt
  const rootReal = await realpath(resolve(cwd)).catch(() => resolve(cwd)), sections: string[] = []
  for (const raw of paths) {
    const candidate = isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw)
    let note = '', body = ''
    try {
      const targetReal = await realpath(candidate), rel = relative(rootReal, targetReal)
      if (rel.startsWith('..') || isAbsolute(rel) || SENSITIVE_INLINE_RE.test(targetReal)) note = '(skipped: outside workspace boundary - ' + raw + ')'
      else {
        const buf = await readFile(targetReal)
        if (!looksTextual(buf.subarray(0, Math.min(buf.length, 4096)).toString('utf8'))) note = '(skipped: binary file - reference it by path and let agy read it with its own tools)'
        else if (buf.byteLength > INLINE_MAX_BYTES) { note = `(truncated to the first ${INLINE_MAX_BYTES} bytes)`; body = truncateUtf8(buf, INLINE_MAX_BYTES).toString('utf8') }
        else body = buf.toString('utf8')
      }
    } catch { note = '(skipped: unreadable - ' + raw + ')' }
    sections.push(`--- file: ${candidate} ${note} ---\n${body}`)
  }
  return prompt + '\n\n' + sections.join('\n\n')
}

export async function schemaArgs(schema: unknown): Promise<{ args: string[]; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'agy-schema-')), file = join(dir, 'schema.json')
  await writeFile(file, JSON.stringify(schema), 'utf8')
  return { args: ['--json-schema', file], cleanup: () => rm(dir, { recursive: true, force: true }) }
}

export const oneshotEnv = (cfg: PluginConfig, account?: ManagedAccount): NodeJS.ProcessEnv =>
  buildAgyEnv({ ...(account === undefined ? {} : { account }), cfg, telemetryFlags: cfg.disableTelemetry })

export interface OneShotResult { ok: boolean; text: string; conversationId: string | null; accountId?: string; error?: string; durationMs: number }
export interface OneShotDeps {
  cfg: () => PluginConfig; bin: () => string | null; pool?: () => AccountPoolManager | undefined
  agyVersion?: () => string | null; resolveAgyVersion?: () => Promise<string | null>
  acquire?: (signal?: AbortSignal) => Promise<() => void>; acquireSlot?: typeof acquireCredentialSlot
  log?: (msg: string) => void; effortUnsupported?: () => readonly string[]; onEffortUnsupported?: (model: string) => void
}

export const shouldAcquireOneShotSlot = (opts: { platform: NodeJS.Platform; account: ManagedAccount | undefined; agyVersion: string | null }): boolean =>
  opts.platform === 'win32' && Boolean(opts.account) && !(opts.account!.dir && !opts.account!.systemHome && supportsSshIsolation(opts.agyVersion))

type AttemptOutcome = { kind: 'done'; result: OneShotResult } | { kind: 'retry'; error: string; durationMs: number } | { kind: 'transient-retry'; error: string; durationMs: number } | { kind: 'effort-refused'; refusedModel: string; durationMs: number }

async function runSingleAttempt(opts: {
  deps: OneShotDeps; cfg: PluginConfig; bin: string; baseArgs: readonly string[]; prompt: string; conversationId?: string
  cwd?: string; hasSchema: boolean; effort?: string; timeoutMs: number; signal?: AbortSignal; pool?: AccountPoolManager
  account?: ManagedAccount; family: ModelFamily; model?: string; canRetry: boolean; onEvent?: (ev: AgyEvent) => void; onAttemptStart?: () => void
}): Promise<AttemptOutcome> {
  const { deps, cfg, bin, baseArgs, prompt, conversationId: reqCid, cwd, hasSchema, effort, timeoutMs, signal, pool, account, family, model, canRetry, onEvent, onAttemptStart } = opts
  const accountTag = account ? { accountId: account.id } : {}, failDone = (error: string, durationMs = 0, conversationId: string | null = null, text = ''): AttemptOutcome => ({ kind: 'done', result: { ok: false, text, conversationId, ...accountTag, error, durationMs } })
  const args = [...baseArgs, ...(reqCid?.trim() ? ['--conversation', reqCid.trim()] : []), '-p', prompt]
  let stdinPayload: string | undefined
  if (shouldUsePromptStdin(args)) { args.splice(args.length - 2, 2); args.push('--input-format', 'stream-json'); stdinPayload = buildStreamInputLine(prompt) }
  let releaseSem: (() => void) | undefined, slotLease: { release(): void } | undefined
  try {
    try {
      if (deps.acquire) releaseSem = await deps.acquire(signal)
      const slotAcq = deps.acquireSlot ?? (process.env.NODE_TEST_CONTEXT === undefined ? acquireCredentialSlot : undefined)
      let agyVer = deps.agyVersion?.() ?? null
      if (process.platform === 'win32' && account?.dir && !account.systemHome && agyVer === null && deps.resolveAgyVersion) agyVer = await deps.resolveAgyVersion().catch(() => null)
      if (slotAcq && pool && account && shouldAcquireOneShotSlot({ platform: process.platform, account, agyVersion: agyVer })) {
        slotLease = await slotAcq(account, pool, { baseDir: pool.dir, proxyUrl: account.proxyUrl || cfg.proxyUrl || detectSystemProxy() || undefined, log: deps.log, signal, dispatchTimeoutMs: cfg.dispatchTimeoutMinutes > 0 ? cfg.dispatchTimeoutMinutes * 60_000 : 60_000, parallel: cfg.parallelSameAccount, respectExternalSignIn: cfg.respectExternalSignIn })
      }
    } catch (e) {
      if (e instanceof AbortedWaitError || signal?.aborted) return failDone('aborted')
      if (e instanceof WaitTimeoutError) return failDone('timed out waiting for agy credential slot')
      if (e instanceof SlotUnavailableError) {
        if (pool && account) { settleSlotUnavailable(pool, account, family, model, e); if (canRetry && pool.selectAccount(family, model) !== null) return { kind: 'retry', error: e.message, durationMs: 0 } }
        return failDone(e.message)
      }
      return failDone(e instanceof Error ? e.message : String(e))
    }
    if (account?.dir) ensureIsolatedKeychain(account.dir)
    const parser = new StreamJsonParser(), toolErrors: string[] = []
    let streamedText = '', prevWasStepText = false, resultText = '', structuredOutput = '', resultOk: boolean | null = null, resultError: string | undefined, conversationId: string | null = null
    const handleEv = (ev: ReturnType<StreamJsonParser['feed']>[number]) => {
      onEvent?.(ev)
      if (ev.kind === 'init' && ev.conversationId) conversationId = ev.conversationId
      if (ev.kind === 'step' && ev.stepKind === 'text' && ev.text) {
        if (ev.fragment) { streamedText += ev.text; prevWasStepText = false }
        else { if (streamedText && prevWasStepText && !streamedText.endsWith('\n')) streamedText += '\n'; streamedText += ev.text; prevWasStepText = true }
      }
      if (ev.kind === 'step' && ev.tool?.error && toolErrors.length < 4) { const m = `${ev.tool.name}: ${ev.tool.error}`; if (!toolErrors.includes(m)) toolErrors.push(m) }
      if (ev.kind === 'result') {
        if (ev.conversationId) conversationId = ev.conversationId
        resultOk = ev.ok; resultText = ev.response; resultError = ev.error
        const rawObj = ev.raw as { result?: { structured_output?: unknown }; structured_output?: unknown } | undefined
        const so = rawObj?.result?.structured_output ?? rawObj?.structured_output
        if (so !== undefined && so !== null) structuredOutput = typeof so === 'string' ? so.trim() : JSON.stringify(so)
      }
    }
    onAttemptStart?.()
    const proc = startAgyProcess({
      bin, args, cwd: cwd?.trim() || cfg.workspaceRoot || undefined, timeoutMs, signal, env: oneshotEnv(cfg, account),
      stdinPayload, stderrKeepalive: true, preemptAutoUpdate: cfg.suppressAgyAutoUpdate, reaper: cfg.agyReaper, idleKillMs: cfg.agyIdleKillMs,
      onLine: (line) => { for (const ev of parser.feed(line + '\n')) handleEv(ev) },
    })
    const outcome = await proc.outcome
    for (const ev of parser.flush()) handleEv(ev)
    if (outcome.aborted) return failDone('aborted', outcome.durationMs, conversationId)
    if (outcome.timedOut) return failDone(`timed out after ${timeoutMs}ms`, outcome.durationMs, conversationId)
    const joined = streamedText.trim(), trimmedResult = resultText.trim()
    const text = hasSchema ? (structuredOutput || trimmedResult || joined) : (joined || resultText)
    const rawErr = [resultError, parser.stats.lastResultError, outcome.stderrTail, resultOk === false ? resultText : ''].filter((s): s is string => typeof s === 'string' && s.trim() !== '').join(' ').trim()
    const failure = settleRunFailure(pool, account, family, model, { rawErr, resultText, resultOk, ...(resultError !== undefined ? { resultError } : {}), text, sawAuthFailure: parser.stats.sawAuthFailure, effortRefusedModel: effort ? parseEffortUnsupported(rawErr) : null })
    if (failure !== null) {
      if (failure.kind === 'effort') return { kind: 'effort-refused', refusedModel: failure.refusedModel, durationMs: outcome.durationMs }
      if (failure.kind === 'transient') return { kind: 'transient-retry', error: failure.error, durationMs: outcome.durationMs }
      if (failure.kind !== 'tos' && failure.kind !== 'non_consumable' && canRetry && pool && pool.selectAccount(family, model) !== null) return { kind: 'retry', error: failure.error, durationMs: outcome.durationMs }
      return failDone(failure.error, outcome.durationMs, conversationId)
    }
    if (outcome.code !== 0 && !text) {
      const detail = parser.stats.lastResultError || (outcome.stderrTail.trim() ? outcome.stderrTail.trim().slice(-300) : toolErrors.join('; '))
      return failDone(`agy exited with code ${outcome.code}${detail ? ': ' + detail : ''}`, outcome.durationMs, conversationId)
    }
    if (text) { if (pool && account) pool.recordSuccess(account.id, family); return { kind: 'done', result: { ok: true, text, conversationId, ...accountTag, durationMs: outcome.durationMs } } }
    return failDone(rawErr || toolErrors.join('; ') || `agy returned empty output (exit code ${outcome.code})`, outcome.durationMs, conversationId, '(no output)')
  } finally { slotLease?.release(); releaseSem?.() }
}

export async function runAgyOnce(deps: OneShotDeps, req: { prompt: string; model?: string; effort?: string; mode?: string; cwd?: string; disableSlashCommands?: boolean; timeoutMs?: number; signal?: AbortSignal; readPaths?: readonly string[]; schema?: unknown; agent?: string; sandbox?: boolean; agySettings?: string; conversationId?: string; onEvent?: (ev: AgyEvent) => void; onAttemptStart?: () => void }): Promise<OneShotResult> {
  const cfg = deps.cfg(), bin = deps.bin()
  if (!bin) return { ok: false, text: '', conversationId: null, error: 'agy binary not found', durationMs: 0 }
  const timeoutMs = req.timeoutMs ?? cfg.timeoutMs
  let printMins = req.timeoutMs !== undefined ? Math.max(1, Math.ceil(req.timeoutMs / 60_000)) : parsePrintTimeoutMinutes(cfg.printTimeout, cfg.printTimeoutMs, 60)
  if (req.timeoutMs === undefined && cfg.maxTurnMinutes > 0 && printMins > cfg.maxTurnMinutes) printMins = cfg.maxTurnMinutes
  const baseArgs = ['--output-format', 'stream-json', '--print-timeout', `${printMins}m`]
  const mode = (req.mode ?? cfg.permissionMode).trim()
  if (mode === 'skip') baseArgs.push('--dangerously-skip-permissions')
  else if (mode && mode !== 'default') baseArgs.push('--mode', mode)
  if (req.disableSlashCommands === true) baseArgs.push('--disable-slash-commands')
  if (req.sandbox ?? cfg.sandbox) baseArgs.push('--sandbox')
  const agent = (req.agent ?? cfg.agent).trim()
  if (agent) baseArgs.push('--agent', agent)
  const effectiveModel = (req.model ?? cfg.defaultModel ?? '').trim(), resolvedModel = effectiveModel ? resolveModelSlug(effectiveModel) : ''
  const rawSettings = (req.agySettings ?? cfg.agySettings).trim()
  const agySettings = mergeOrchestratorIntoAgySettings(rawSettings || undefined, isOrchestratorModel(resolvedModel) ? buildOrchestratorSettingsObject(cfg) : undefined, (fp) => readTextCached(fp) ?? readFileSync(fp, 'utf8'))
  if (agySettings !== undefined) baseArgs.push('--settings', agySettings)
  if (effectiveModel) baseArgs.push('--model', effectiveModel)
  let activeEffort = (req.effort ?? '').trim()
  if (activeEffort && effectiveModel && (deps.effortUnsupported?.() ?? []).some((m) => m && sameModelId(m, effectiveModel))) activeEffort = ''
  let prompt = req.prompt
  if (req.readPaths?.length) prompt = await inlineFiles(prompt, req.readPaths, req.cwd?.trim() || cfg.workspaceRoot || process.cwd())
  prompt = stripNulBytes(prompt)
  const pool = deps.pool?.(), family = modelFamilyOf(effectiveModel || 'gemini')
  const maxAttempts = pool ? Math.min(Math.max(1, pool.getAccounts().filter((a) => a.enabled).length), 17) : 1
  const tried = new Set<string>(), hasSchema = req.schema !== undefined && req.schema !== null
  let totalDurationMs = 0, lastError = '', effortRetried = false, transientRetries = 0, cleanup: (() => Promise<void>) | null = null
  try {
    if (hasSchema) { const sa = await schemaArgs(req.schema); baseArgs.push(...sa.args); cleanup = sa.cleanup }
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (req.signal?.aborted) return { ok: false, text: '', conversationId: null, error: 'aborted', durationMs: totalDurationMs }
      let account: ManagedAccount | undefined
      if (pool && pool.getAccounts().length > 0) {
        const sel = pool.selectAccount(family, effectiveModel || undefined)
        if (!sel || tried.has(sel.id)) return { ok: false, text: '', conversationId: null, error: lastError || 'All Antigravity accounts are currently unavailable (cooling down, quota exhausted, or disabled)', durationMs: totalDurationMs }
        account = sel; tried.add(sel.id)
      }
      const out = await runSingleAttempt({
        deps, cfg, bin, baseArgs: activeEffort ? [...baseArgs, '--effort', activeEffort] : baseArgs, prompt,
        ...(attempt === 0 && req.conversationId !== undefined ? { conversationId: req.conversationId } : {}),
        ...(req.cwd !== undefined ? { cwd: req.cwd } : {}), hasSchema, ...(activeEffort ? { effort: activeEffort } : {}),
        timeoutMs, ...(req.signal !== undefined ? { signal: req.signal } : {}), ...(pool !== undefined ? { pool } : {}),
        ...(account !== undefined ? { account } : {}), family, ...(effectiveModel ? { model: effectiveModel } : {}),
        canRetry: attempt + 1 < maxAttempts, ...(req.onEvent !== undefined ? { onEvent: req.onEvent } : {}), ...(req.onAttemptStart !== undefined ? { onAttemptStart: req.onAttemptStart } : {}),
      })
      if (out.kind === 'effort-refused') {
        totalDurationMs += out.durationMs; deps.onEffortUnsupported?.(out.refusedModel)
        if (!effortRetried) { effortRetried = true; activeEffort = ''; if (account) tried.delete(account.id); attempt--; continue }
        return { ok: false, text: '', conversationId: null, ...(account ? { accountId: account.id } : {}), error: `effort "${activeEffort}" is not supported for model ${out.refusedModel}`, durationMs: totalDurationMs }
      }
      if (out.kind === 'transient-retry') {
        totalDurationMs += out.durationMs; lastError = out.error
        if (transientRetries < 2) {
          transientRetries++; await sleepWithAbort(transientRetryDelayMs(transientRetries), req.signal)
          if (req.signal?.aborted) return { ok: false, text: '', conversationId: null, error: 'aborted', durationMs: totalDurationMs }
          if (account) tried.delete(account.id); attempt--; continue
        }
        if (pool && account && attempt + 1 < maxAttempts) {
          pool.advanceAccount(account.id, family, effectiveModel || undefined)
          const next = pool.selectAccount(family, effectiveModel || undefined)
          if (next && !tried.has(next.id)) continue
        }
        return { ok: false, text: '', conversationId: null, ...(account ? { accountId: account.id } : {}), error: out.error, durationMs: totalDurationMs }
      }
      if (out.kind === 'retry') { totalDurationMs += out.durationMs; lastError = out.error; continue }
      return { ...out.result, durationMs: totalDurationMs + out.result.durationMs }
    }
    return { ok: false, text: '', conversationId: null, error: lastError || 'All Antigravity accounts are currently unavailable', durationMs: totalDurationMs }
  } finally { if (cleanup) void cleanup().catch(() => {}) }
}
