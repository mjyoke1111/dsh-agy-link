import type { ManagedAccount } from '../../common/pool-types.ts'
import { extractAgyQuotaBanner, looksLikeHardRateLimit, type PluginConfig } from '../../common/types.ts'
import { acquireCredentialSlot } from '../../host/credential-slot.ts'
import { StreamJsonParser } from '../../host/parser.ts'
import type { AccountPoolManager } from '../../host/pool.ts'
import { ensureIsolatedKeychain, probeProcess, resolveAgyBin } from '../../host/runner.ts'
import { parseEffortUnsupported, sameModelId } from '../../provider/effort-policy.ts'
import { supportsSshIsolation } from '../../runtime/agy/env.ts'
import { buildAgyEnv } from '../../runtime/net/account-env.ts'
import { describeWarmupError, isModelUnavailableError, toCliWarmupModel } from './policy.ts'

export interface CliProbeOutcome { code: number | null; stdout: string; stderr: string; durationMs: number }
export interface WarmupProbeOptions { effort?: boolean }
export interface WarmupCliDeps {
  bin?: () => string | null
  runCliProbe?: (account: ManagedAccount, model: string, options?: WarmupProbeOptions) => Promise<CliProbeOutcome>
  effortUnsupported?: () => readonly string[]
  onEffortUnsupported?: (model: string) => void
  sleep?: (ms: number) => Promise<void>
  isBusy?: () => boolean
}
export interface WarmupProbeResult { ok: boolean; status?: number; error?: string; durationMs: number; terminal?: boolean }
export interface WarmupProbeContext {
  pool: AccountPoolManager; cfg: () => PluginConfig; proxy: () => string; agyVersion: () => string | null
  log: (msg: string) => void; bin?: () => string | null
  prepareToken?: (account: ManagedAccount) => Promise<boolean>
  acquireSlot?: typeof acquireCredentialSlot
}

export const supportsProbeEffort = (cliModel: string): boolean => cliModel.startsWith('gemini-')

function classifyProbe(account: ManagedAccount, ctx: WarmupProbeContext, cliModel: string, raw: CliProbeOutcome): WarmupProbeResult {
  const parser = new StreamJsonParser()
  let responseText = '', sawResultEvent = false, resultTotalTokens: number | undefined
  for (const ev of [...parser.feed(raw.stdout + '\n'), ...parser.flush()]) {
    if (ev.kind === 'step' && ev.stepKind === 'text' && ev.text) responseText += ev.text + '\n'
    if (ev.kind === 'result') {
      sawResultEvent = true
      if (ev.response) responseText += ev.response
      if (typeof ev.usage?.total_tokens === 'number') resultTotalTokens = ev.usage.total_tokens
    }
  }
  const combined = [parser.stats.lastResultError ?? '', raw.stderr, responseText, raw.stdout].filter(Boolean).join('\n')
  const described = describeWarmupError(raw.code ?? 0, combined)
  if (described.terminal) {
    ctx.pool.markAuthRequired(account.id, described.error)
    ctx.log(`[agy-link] warmup: ${account.alias || account.id} hit terminal ToS restriction: ${described.error}`)
    return { ok: false, status: 403, error: described.error, durationMs: raw.durationMs, terminal: true }
  }
  if (/VALIDATION_REQUIRED|verify your account/i.test(combined)) {
    ctx.pool.markAuthRequired(account.id, described.error)
    return { ok: false, status: 403, error: described.error, durationMs: raw.durationMs }
  }
  const quotaBanner = extractAgyQuotaBanner(responseText) ?? extractAgyQuotaBanner(combined)
  if (quotaBanner !== undefined || looksLikeHardRateLimit(combined)) {
    return { ok: false, status: 429, error: (quotaBanner ?? parser.stats.lastResultError ?? raw.stderr ?? 'Rate limit / quota reached').trim().slice(0, 1000), durationMs: raw.durationMs }
  }
  if (isModelUnavailableError(combined)) return { ok: false, error: `Model is retired upstream: ${cliModel}`, durationMs: raw.durationMs }
  if (raw.code === 0 && !parser.stats.lastResultError) {
    if (resultTotalTokens === 0 || (sawResultEvent && resultTotalTokens === undefined && responseText.trim() === '')) {
      return { ok: false, error: 'Warmup probe reached no model (0 tokens used); quota window not activated', durationMs: raw.durationMs }
    }
    return { ok: true, status: 200, durationMs: raw.durationMs }
  }
  return { ok: false, error: (parser.stats.lastResultError || raw.stderr || 'agy warmup probe failed').trim().slice(0, 1000), durationMs: raw.durationMs }
}

async function runDefaultCliProbe(ctx: WarmupProbeContext, account: ManagedAccount, model: string, options: WarmupProbeOptions = {}): Promise<CliProbeOutcome> {
  const bin = ctx.bin?.() || resolveAgyBin(ctx.cfg())
  if (!bin) return { code: 127, stdout: '', stderr: 'agy binary not found', durationMs: 0 }
  const cfg = ctx.cfg()
  if (account.dir && !account.systemHome) ensureIsolatedKeychain(account.dir)
  if (ctx.prepareToken) await ctx.prepareToken(account).catch(() => false)
  const start = Date.now()
  let slotLease: Awaited<ReturnType<typeof acquireCredentialSlot>>
  const acquirer = ctx.acquireSlot ?? (process.env.NODE_TEST_CONTEXT === undefined ? acquireCredentialSlot : undefined)
  if (process.platform === 'win32' && acquirer && !(account.dir && !account.systemHome && supportsSshIsolation(ctx.agyVersion()))) {
    try {
      slotLease = await acquirer(account, ctx.pool, {
        baseDir: ctx.pool.dir, proxyUrl: account.proxyUrl?.trim() || ctx.proxy() || undefined,
        dispatchTimeoutMs: 10_000, parallel: cfg.parallelSameAccount !== false, respectExternalSignIn: cfg.respectExternalSignIn, log: ctx.log,
      })
    } catch (e) {
      return { code: 1, stdout: '', stderr: `credential slot busy or unavailable: ${String(e)}`, durationMs: Date.now() - start }
    }
  }
  try {
    const cliModel = toCliWarmupModel(model)
    const args = ['--output-format', 'stream-json', '--print-timeout', '1m', '--mode', 'plan', '--model', cliModel]
    if (options.effort !== false && supportsProbeEffort(cliModel)) args.push('--effort', 'low')
    args.push('-p', 'hi')
    const env = buildAgyEnv({ account, cfg: { ...cfg, proxyUrl: cfg.proxyUrl || ctx.proxy() || '' }, telemetryFlags: Boolean(cfg.disableTelemetry) })
    const out = await probeProcess(bin, args, 45_000, undefined, env, cfg.suppressAgyAutoUpdate)
    return { code: out.code, stdout: out.stdout, stderr: out.stderrTail, durationMs: Date.now() - start }
  } finally {
    try { slotLease?.release() } catch {}
  }
}

export async function runWarmupProbe(ctx: WarmupProbeContext, deps: WarmupCliDeps, account: ManagedAccount, modelName: string): Promise<WarmupProbeResult> {
  const cliModel = toCliWarmupModel(modelName)
  const runner = deps.runCliProbe ?? ((acc, m, o) => runDefaultCliProbe(ctx, acc, m, o))
  const wantEffort = supportsProbeEffort(cliModel) && !(deps.effortUnsupported?.() ?? []).some((m) => m !== '' && sameModelId(m, cliModel))
  let raw: CliProbeOutcome
  try {
    raw = await runner(account, cliModel, { effort: wantEffort })
    if (wantEffort) {
      const refused = parseEffortUnsupported([raw.stdout, raw.stderr].join('\n'))
      if (refused !== null) {
        deps.onEffortUnsupported?.(refused)
        ctx.log(`[Warmup] ${refused} refuses --effort; retrying without it`)
        raw = await runner(account, cliModel, { effort: false })
      }
    }
  } catch (err) {
    return { ok: false, error: String(err), durationMs: 0 }
  }
  return classifyProbe(account, ctx, cliModel, raw)
}
