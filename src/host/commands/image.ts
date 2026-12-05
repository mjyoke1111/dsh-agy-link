import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { isAbsolute, resolve } from 'node:path'
import { stateDir } from '../../common/config.ts'
import { formatImageResultMarkdown } from '../image-tool.ts'
import type { ImageRequest } from '../image.ts'
import { defaultMediaDir, stageImages, type ImageReader, type ImageRefLike } from '../media.ts'
import { err, ok, type CommandContext, type CommandDeps } from './shared.ts'
import { resolveSessionWorkspace } from './slash-context.ts'

const IMAGE_USAGE = 'Usage: `/agy image <prompt> [-a <ratio>] [-n <name>] [-i <refPath>] [-o <outPath>] [--model <id>] [--effort <level>]`\nAliases: `/agy img ...`'
const FLAG_MAP: Record<string, 'aspectRatio' | 'name' | 'ref' | 'outPath' | 'model' | 'effort' | 'prompt'> = {
  '-a': 'aspectRatio', '--aspect-ratio': 'aspectRatio', '--ratio': 'aspectRatio',
  '-n': 'name', '--name': 'name', '-i': 'ref', '--image': 'ref', '--ref': 'ref', '--reference': 'ref',
  '-o': 'outPath', '--out': 'outPath', '--output': 'outPath', '--model': 'model', '--effort': 'effort', '-p': 'prompt', '--prompt': 'prompt',
}

export function tokenizeImageArgs(input: string): string[] {
  const tokens: string[] = []
  let cur = '', quote: '"' | "'" | null = null, hasToken = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (quote !== null) {
      if (ch === '\\' && i + 1 < input.length && (input[i + 1] === quote || input[i + 1] === '\\')) cur += input[++i]
      else if (ch === quote) quote = null
      else cur += ch
      hasToken = true; continue
    }
    if (ch === '"' || ch === "'") { quote = ch; hasToken = true; continue }
    if (/\s/.test(ch)) { if (hasToken) { tokens.push(cur); cur = ''; hasToken = false } continue }
    cur += ch; hasToken = true
  }
  if (hasToken) tokens.push(cur)
  return tokens
}

export function parseImageCommandInput(raw: string): ImageRequest | { error: string } {
  const afterSub = raw.trim().replace(/^(?:\/agy\s+)?(?:image|img)\s*/i, '').trim()
  if (!afterSub) return { error: IMAGE_USAGE }
  const tokens = tokenizeImageArgs(afterSub), promptParts: string[] = [], refs: string[] = []
  const fields: Partial<Record<'aspectRatio' | 'name' | 'outPath' | 'model' | 'effort', string>> = {}
  let force = false
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!
    if (tok === '--force') { force = true; continue }
    const kind = FLAG_MAP[tok]
    if (!kind) { promptParts.push(tok); continue }
    if (i + 1 >= tokens.length) return { error: `missing value for ${tok}\n${IMAGE_USAGE}` }
    const v = tokens[++i]!
    if (kind === 'ref') refs.push(v)
    else if (kind === 'prompt') promptParts.push(v)
    else fields[kind] = v
  }
  const prompt = promptParts.join(' ').trim()
  if (!prompt) return { error: `Prompt is required.\n${IMAGE_USAGE}` }
  return { prompt, ...fields, ...(refs.length ? { imagePaths: refs } : {}), ...(force ? { force: true } : {}) }
}

async function stageCommandImageAttachments(deps: CommandDeps, ctx: CommandContext): Promise<string[]> {
  const raw = (ctx.invocation as { attachments?: readonly unknown[] } | undefined)?.attachments
  if (!Array.isArray(raw) || !raw.length) return []
  const refs: ImageRefLike[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const obj = item as { type?: unknown; attachment?: unknown }
    if (obj.type !== undefined && obj.type !== 'image') continue
    const ref = (obj.attachment && typeof obj.attachment === 'object' ? obj.attachment : obj) as Partial<ImageRefLike>
    if (typeof ref.attachmentId === 'string' && ref.attachmentId && typeof ref.mediaType === 'string') refs.push(ref as ImageRefLike)
  }
  if (!refs.length) return []
  const cfg = deps.cfg(), dir = deps.mediaDir?.() || (cfg.mediaDir || defaultMediaDir(stateDir()))
  const agentId = (ctx.invocation?.agent as { id?: unknown } | undefined)?.id
  const key = typeof agentId === 'string' && agentId.trim() ? agentId.trim().replace(/[^a-zA-Z0-9_-]+/g, '_') : 'cmd-image'
  const readImage: ImageReader = deps.readImage ? (r) => deps.readImage!(r) : async () => null
  return (await stageImages({ dir, key, images: refs, readImage, maxImages: cfg.mediaMaxImages, maxBytes: cfg.mediaMaxBytes })).staged.map((s) => s.path)
}

export async function handleImage(deps: CommandDeps, ctx: CommandContext): Promise<CommandResult> {
  if (!deps.imageService) return err('Image service is not initialized in this host.')
  const parsed = parseImageCommandInput(ctx.raw || `${ctx.sub} ${ctx.arg}`.trim())
  if ('error' in parsed) return err(parsed.error)
  const baseCwd = resolveSessionWorkspace(deps, ctx) || process.cwd()
  const merged = [...(parsed.imagePaths?.map((p) => (isAbsolute(p) ? p : resolve(baseCwd, p))) ?? []), ...(await stageCommandImageAttachments(deps, ctx))]
  const req: ImageRequest = { ...parsed, ...(merged.length ? { imagePaths: merged } : {}), ...(parsed.outPath && !isAbsolute(parsed.outPath) ? { outPath: resolve(baseCwd, parsed.outPath) } : {}) }
  const res = await deps.imageService().generate(req, ctx.invocation?.signal)
  return res.ok ? ok(formatImageResultMarkdown(res)) : err(`Image generation failed (${res.code ?? 'AGY_ERROR'}): ${res.error ?? 'unknown error'}`)
}
