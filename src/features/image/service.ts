import { isAbsolute, resolve as resolvePath } from 'node:path'
import { statSafe } from '../../common/fast-io.ts'
import { Err, extractQuotaErrorModel, isTransientBurstRateLimit, looksLikeHardRateLimit, looksLikeTosViolation, type PluginConfig } from '../../common/types.ts'
import { buildImageAgentPrompt, normalizeAspectRatio, normalizeImageName, parseImageReply, resolveImageTarget } from './prompt.ts'
import { candidateArtifacts, copyArtifact, simplifyRatio, validateArtifact, type ValidatedImage } from './artifacts.ts'
import { SUPPORTED_ASPECT_RATIOS, type ImageAgentResult, type ImageFailureCode, type ImageRequest, type ImageResult, type ImageServiceDeps, type ImageTarget } from './types.ts'

const isHardQuota = (text: string | undefined): text is string =>
  Boolean(text?.trim() && looksLikeHardRateLimit(text) && !isTransientBurstRateLimit(text) && !looksLikeTosViolation(text))

function detectHardQuotaError(res: ImageAgentResult, replyError?: string): string | null {
  if (!res.ok) {
    const err = res.error ?? ''
    if (looksLikeTosViolation(err) || isTransientBurstRateLimit(err)) return null
    return res.code === Err.RATE_LIMIT || res.code === Err.QUOTA || isHardQuota(err) ? (err || 'Antigravity quota exhausted') : null
  }
  const hit = res.toolCalls.find((t) => (t.name === 'generate_image' || t.name === 'invoke_subagent') && isHardQuota(t.error))
  return hit?.error ?? (isHardQuota(replyError) ? replyError : null)
}

export const emptyImageResult = (req: ImageRequest, model: string, effort: string): ImageResult => ({
  ok: false, path: '', mime: '', width: 0, height: 0, aspectRatio: req.aspectRatio ?? '',
  bytes: 0, name: req.name ?? '', prompt: req.prompt, model, effort, durationMs: 0, attempts: 0,
})

interface PreparedInput { prompt: string; aspectRatio?: string; name: string; refs: string[]; maxBytes: number; maxAttempts: number; cacheKey: string; bridgePrompt: string }
interface AttemptContext extends PreparedInput { req: ImageRequest; cfg: PluginConfig; target: ImageTarget; last: ImageResult }

const RETRYABLE_CODES = new Set<ImageFailureCode>(['IMAGE_NOT_FOUND', 'TIMEOUT', 'NO_ACCOUNT', 'IMAGE_REGION_UNSUPPORTED', 'AGY_ERROR'])

function mapAgentCode(code: string | undefined): ImageFailureCode {
  if (code === Err.ELIGIBILITY) return 'IMAGE_REGION_UNSUPPORTED'
  if (code === Err.RATE_LIMIT || code === Err.QUOTA) return 'NO_ACCOUNT'
  if (code === Err.TIMEOUT) return 'TIMEOUT'
  if (code === Err.AUTH || code === Err.INVALID_CREDENTIAL) return 'AGY_AUTH'
  return code === 'ABORTED' ? 'ABORTED' : 'AGY_ERROR'
}

export class ImageService {
  private readonly cache = new Map<string, ImageResult>()
  constructor(private readonly deps: ImageServiceDeps) {}

  private now(): number { return this.deps.now?.() ?? Date.now() }
  target(override?: { model?: string; effort?: string }): ImageTarget { return resolveImageTarget(this.deps.cfg(), override, this.deps.catalog?.()) }

  private prepare(req: ImageRequest, cfg: PluginConfig, target: ImageTarget): { ok: false; result: ImageResult } | { ok: true; value: PreparedInput } {
    const fail = (code: ImageFailureCode, error: string) => ({ ok: false as const, result: { ...emptyImageResult(req, target.model, target.effort), code, error } })
    const prompt = req.prompt.trim()
    if (!prompt) return fail('EMPTY_PROMPT', 'prompt is required')
    let aspectRatio: string | undefined
    if (req.aspectRatio?.trim()) {
      const norm = normalizeAspectRatio(req.aspectRatio)
      if (!norm) return fail('BAD_PARAMS', `unsupported aspect ratio "${req.aspectRatio}"; supported: ${SUPPORTED_ASPECT_RATIOS.join(', ')}`)
      aspectRatio = norm
    }
    const name = normalizeImageName(req.name, this.now()), refs: string[] = []
    for (const raw of req.imagePaths ?? []) {
      const abs = isAbsolute(raw) ? raw : resolvePath(raw)
      if (!statSafe(abs)) return fail('BAD_PARAMS', `reference image not found: ${raw}`)
      refs.push(abs)
    }
    if (!this.deps.bin()) return fail('AGY_NOT_INSTALLED', 'agy binary not found — install it via https://antigravity.google/docs/cli/install')
    const cacheKey = JSON.stringify([target.model, target.effort, prompt, req.name ?? '', req.aspectRatio ?? '', req.imagePaths ?? [], req.outPath ?? ''])
    const bridgePrompt = buildImageAgentPrompt({ prompt, name, ...(aspectRatio ? { aspectRatio } : {}), ...(refs.length ? { imagePaths: refs } : {}) })
    return { ok: true, value: { prompt, aspectRatio, name, refs, maxBytes: req.maxBytes ?? cfg.imageMaxBytes, maxAttempts: Math.max(1, 1 + Math.round(cfg.imageRetries)), cacheKey, bridgePrompt } }
  }

  async generate(req: ImageRequest, signal?: AbortSignal): Promise<ImageResult> {
    const cfg = this.deps.cfg()
    const target = this.target({ ...(req.model !== undefined ? { model: req.model } : {}), ...(req.effort !== undefined ? { effort: req.effort } : {}) })
    const prepared = this.prepare(req, cfg, target)
    if (!prepared.ok) return prepared.result
    const input = prepared.value, cached = this.cache.get(input.cacheKey)
    if (req.force !== true && cached?.ok) {
      if (cached.path && statSafe(cached.path)) return { ...cached, durationMs: 0, attempts: 0 }
      this.cache.delete(input.cacheKey)
    }
    const last = emptyImageResult({ ...req, name: input.name, ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}) }, target.model, target.effort)
    return this.runAttempts({ ...input, req, cfg, target, last }, signal)
  }

  private async runAttempts(ctx: AttemptContext, signal?: AbortSignal): Promise<ImageResult> {
    const { req, cfg, target, prompt, aspectRatio, name, refs, maxBytes, maxAttempts, cacheKey, bridgePrompt } = ctx
    let last = ctx.last, effort = target.effort, effortFallbackUsed = false, quotaHopsUsed = 0
    const quotaModel = (this.deps.imageQuotaModel?.() ?? '').trim(), failedAccounts: string[] = []
    const maxQuotaHops = Math.min(Math.max(0, Math.round(this.deps.poolQuotaHops?.() ?? 0)), 16)
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const startedAt = this.now()
      last.effort = effort
      const res = await this.deps.run({
        prompt: bridgePrompt, model: target.model, effort, permissionMode: req.permissionMode ?? cfg.permissionMode,
        timeoutMs: req.timeoutMs ?? cfg.imageTimeoutMs, imagePaths: refs,
        ...(quotaModel ? { quotaModel } : {}), ...(failedAccounts.length ? { excludeAccountIds: [...failedAccounts] } : {}),
        ...(signal ? { signal } : {}),
      })
      last.attempts = attempt + quotaHopsUsed; last.durationMs = this.now() - startedAt
      if (res.conversationId !== undefined) last.conversationId = res.conversationId
      if (!res.ok && looksLikeTosViolation(res.error)) return { ...last, ok: false, code: 'AGY_ERROR', error: res.error ?? 'account suspended (TOS_VIOLATION)' }
      const reply = res.ok ? parseImageReply(res.text) : { error: undefined }
      if (res.ok && quotaModel && res.accountId) this.deps.onModelSuccess?.(res.accountId, quotaModel)
      const quotaErr = detectHardQuotaError(res, reply.error)
      if (quotaErr !== null) {
        last = { ...last, ok: false, code: 'NO_ACCOUNT', error: quotaErr }
        if (res.accountId && !failedAccounts.includes(res.accountId)) failedAccounts.push(res.accountId)
        const canSwitch = this.deps.onQuotaExhausted ? this.deps.onQuotaExhausted(res.accountId, extractQuotaErrorModel(quotaErr) ?? target.model, quotaErr, quotaModel || undefined) : true
        if (canSwitch && quotaHopsUsed < maxQuotaHops) { quotaHopsUsed++; attempt--; continue }
        if (canSwitch && attempt < maxAttempts) continue
        return last
      }
      if (!res.ok) {
        const failure = res.error ?? ''
        if (!effortFallbackUsed && effort && /--effort/i.test(failure) && /not supported/i.test(failure)) { effortFallbackUsed = true; effort = ''; attempt--; continue }
        const code = mapAgentCode(res.code)
        last = { ...last, ok: false, code, error: res.error ?? 'image generation failed' }
        if (RETRYABLE_CODES.has(code) && attempt < maxAttempts) continue
        return last
      }
      const toolErr = res.toolCalls.find((t) => t.name === 'generate_image' && t.error)?.error ?? reply.error
      if (toolErr) { last = { ...last, ok: false, code: 'IMAGE_TOOL_ERROR', error: toolErr }; if (attempt < maxAttempts) continue; return last }

      const list = await candidateArtifacts(res, startedAt)
      let validated: ValidatedImage | null = null, firstFailure: ImageResult | null = null
      for (const candidate of list) {
        const v = await validateArtifact(candidate, maxBytes, aspectRatio)
        if (v.ok) { validated = v.image; break }
        if (!firstFailure && v.code !== 'IMAGE_NOT_FOUND') firstFailure = { ...last, ok: false, code: v.code, error: v.error }
      }
      if (!validated) {
        last = firstFailure ?? { ...last, ok: false, code: 'IMAGE_NOT_FOUND', error: list.length ? `no valid image artifact among: ${list.join(', ')}` : 'the agent finished but no generated image was found (did it call generate_image?)' }
        if (last.code && RETRYABLE_CODES.has(last.code) && attempt < maxAttempts) continue
        return last
      }
      let finalPath = validated.path
      if (req.outPath?.trim()) {
        try { finalPath = await copyArtifact(validated.path, req.outPath) }
        catch (e) { return { ...last, ok: false, code: 'HOST_UNAVAILABLE', error: `failed to copy the image to ${req.outPath}: ${e instanceof Error ? e.message : String(e)}` } }
      }
      const result = await this.buildSuccess(req, cfg, validated, finalPath, aspectRatio, name, prompt, target.model, effort, last.durationMs, attempt, res.conversationId, res.accountId)
      this.cache.set(cacheKey, { ...result })
      while (this.cache.size > 50) { const k = this.cache.keys().next().value; if (k === undefined) break; this.cache.delete(k) }
      return result
    }
    return last
  }

  private async buildSuccess(req: ImageRequest, cfg: PluginConfig, v: ValidatedImage, finalPath: string, aspectRatio: string | undefined, name: string, prompt: string, model: string, effort: string, durationMs: number, attempts: number, conversationId?: string, accountId?: string): Promise<ImageResult> {
    const result: ImageResult = {
      ok: true, path: finalPath, ...(finalPath !== v.path ? { sourcePath: v.path } : {}), uri: 'file://' + v.path,
      mime: v.mime, width: v.width, height: v.height, aspectRatio: aspectRatio ?? simplifyRatio(v.width, v.height),
      bytes: v.bytes, name, prompt, model, effort, durationMs, attempts,
      ...(conversationId !== undefined ? { conversationId } : {}), ...(accountId !== undefined ? { accountId } : {}),
    }
    if (!req.outPath?.trim() && cfg.imageOutputDir.trim()) {
      try { result.path = await copyArtifact(v.path, cfg.imageOutputDir.trim()); result.sourcePath = v.path } catch {}
    }
    return result
  }
}

const formatBytes = (n: number): string => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`)
export const imageSummary = (res: ImageResult): string =>
  res.ok ? `${res.path}\n${res.width}x${res.height} · ${res.mime} · ${formatBytes(res.bytes)} · ${res.model}` : `image generation failed: ${res.error ?? 'unknown error'}`
