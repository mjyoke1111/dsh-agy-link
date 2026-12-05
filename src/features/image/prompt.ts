import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { PluginConfig } from '../../common/types.ts'
import { PREFERRED_GEMINI_FLASH, PREFERRED_GEMINI_HYDROGEN } from '../../common/model-lineup.ts'
import { SUPPORTED_ASPECT_RATIOS, type ImageCatalogLike, type ImageTarget } from './types.ts'

const IMAGE_PATH_RE = /(?<![\w:/])(?:file:\/\/\/?)?(?:[A-Za-z]:[\\/]|\\\\wsl\.localhost\\|\/|~\/)[^\s"'`<>|]+?\.(?:png|jpe?g|webp|gif|bmp)\b/gi

export function normalizeAspectRatio(value: string | undefined): string | null {
  const m = value?.trim() ? /^(\d{1,2})\s*[:x/×-]\s*(\d{1,2})$/.exec(value.trim()) : null
  if (!m) return null
  const canonical = `${m[1]}:${m[2]}`
  return (SUPPORTED_ASPECT_RATIOS as readonly string[]).includes(canonical) ? canonical : null
}

export function normalizeImageName(value: string | undefined, now: number): string {
  const fallback = `agy-image-${now}`
  const ascii = (value ?? '').trim().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/_+/g, '_').replace(/^[._-]+|[._-]+$/g, '').slice(0, 80)
  return ascii || fallback
}

export function resolveImageTarget(cfg: PluginConfig, override?: { model?: string; effort?: string }, catalog?: ImageCatalogLike): ImageTarget {
  const autoModel = catalog?.source === 'discovered' && !catalog.models.some((m) => m.id === PREFERRED_GEMINI_HYDROGEN) ? PREFERRED_GEMINI_FLASH : PREFERRED_GEMINI_HYDROGEN
  const model = (override?.model ?? cfg.imageModel ?? '').trim() || (cfg.defaultModel ?? '').trim() || autoModel
  return { model, effort: (override?.effort ?? cfg.imageEffort ?? '').trim() }
}

export function buildImageAgentPrompt(spec: { prompt: string; name: string; aspectRatio?: string; imagePaths?: readonly string[] }): string {
  return [
    'Call the `generate_image` tool exactly once to create the image described below.',
    '',
    'Pass these arguments VERBATIM. Do not rewrite, translate, shorten, beautify or "improve" the Prompt:',
    '- Prompt: ' + JSON.stringify(spec.prompt),
    '- ImageName: ' + JSON.stringify(spec.name),
    ...(spec.aspectRatio ? ['- AspectRatio: ' + JSON.stringify(spec.aspectRatio)] : []),
    ...(spec.imagePaths?.length ? ['- ImagePaths: ' + JSON.stringify(spec.imagePaths)] : []),
    '',
    'Use the tool yourself. If your instructions require delegating to the built-in image-generator subagent, hand it these exact arguments unchanged.',
    'Do not use any other tool. Do not edit files. Do not ask follow-up questions.',
    'When the tool returns, reply with exactly one line:',
    'IMAGE_PATH=<absolute path of the generated image>',
    'If the tool fails, reply with exactly one line:',
    'IMAGE_ERROR=<the error message>',
  ].join('\n')
}

export function parseImageReply(text: string): { path?: string; error?: string } {
  const out: { path?: string; error?: string } = {}
  const p = /IMAGE_PATH\s*=\s*(.+)/i.exec(text)?.[1]?.trim().replace(/^`|`$/g, '')
  if (p) out.path = p
  const e = /IMAGE_ERROR\s*=\s*(.+)/i.exec(text)?.[1]?.trim()
  if (e) out.error = e
  return out
}

export function extractImagePaths(text: string): string[] {
  const found: string[] = [], seen = new Set<string>()
  for (const m of text.matchAll(IMAGE_PATH_RE)) {
    let p = m[0].trim()
    if (p.startsWith('file://')) { p = p.slice(7); if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1) }
    if (p.startsWith('~/')) p = join(homedir(), p.slice(2))
    if (isAbsolute(p) && !seen.has(p)) { seen.add(p); found.push(p) }
  }
  return found
}
