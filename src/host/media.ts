// Multimodal attachment staging to local media directory for agy file/vision tools.
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface ImageRefLike {
  attachmentId: string
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
  bytes: number; width: number; height: number; name?: string
}
export type MediaKind = 'image' | 'pdf' | 'audio' | 'video'
export interface MediaRefLike {
  attachmentId: string; mediaType: string; bytes?: number; width?: number; height?: number
  name?: string; path?: string; data?: Uint8Array | string
}
export type ImageReader = (ref: ImageRefLike) => Promise<Uint8Array | null>
export type MediaReader = (ref: MediaRefLike) => Promise<Uint8Array | null>
export interface StagedImage {
  path: string; name: string; width: number; height: number; bytes: number
  attachmentId: string; kind?: MediaKind; mediaType?: string
}
export interface StageResult { promptSuffix: string; staged: StagedImage[]; stagedIds: string[]; skipped: number }

const ID_CLEAN_RE = /[^a-zA-Z0-9_-]+/g
const DATA_URI_RE = /^data:[^;]+;base64,/
const MIME_ALIASES: Record<string, string> = {
  'image/jpg': 'image/jpeg', 'audio/wave': 'audio/wav', 'audio/x-wav': 'audio/wav',
  'audio/x-m4a': 'audio/mp4', 'audio/m4a': 'audio/mp4', 'audio/mp3': 'audio/mpeg',
}
const EXT_BY_MIME: Record<string, { ext: string; kind: MediaKind }> = {
  'image/png': { ext: 'png', kind: 'image' }, 'image/jpeg': { ext: 'jpg', kind: 'image' },
  'image/webp': { ext: 'webp', kind: 'image' }, 'image/gif': { ext: 'gif', kind: 'image' },
  'image/bmp': { ext: 'bmp', kind: 'image' }, 'image/avif': { ext: 'avif', kind: 'image' },
  'application/pdf': { ext: 'pdf', kind: 'pdf' },
  'audio/mpeg': { ext: 'mp3', kind: 'audio' }, 'audio/wav': { ext: 'wav', kind: 'audio' },
  'audio/mp4': { ext: 'm4a', kind: 'audio' }, 'audio/aac': { ext: 'aac', kind: 'audio' },
  'audio/flac': { ext: 'flac', kind: 'audio' }, 'audio/opus': { ext: 'opus', kind: 'audio' },
  'audio/ogg': { ext: 'ogg', kind: 'audio' }, 'audio/webm': { ext: 'webm', kind: 'audio' },
  'video/mp4': { ext: 'mp4', kind: 'video' }, 'video/webm': { ext: 'webm', kind: 'video' },
  'video/quicktime': { ext: 'mov', kind: 'video' }, 'video/x-matroska': { ext: 'mkv', kind: 'video' },
  'video/ogg': { ext: 'ogv', kind: 'video' },
}

export function normalizeMediaType(raw: string): string {
  const base = raw.split(';')[0]?.trim().toLowerCase() ?? ''
  return MIME_ALIASES[base] ?? base
}
export const mediaKindFor = (mediaType: string): MediaKind | null => EXT_BY_MIME[normalizeMediaType(mediaType)]?.kind ?? null
const mediaExtFor = (mediaType: string): string => EXT_BY_MIME[normalizeMediaType(mediaType)]?.ext ?? 'bin'

function idFragment(attachmentId: string): string {
  const cleaned = attachmentId.replace(ID_CLEAN_RE, '_')
  if (cleaned === '') return 'img'
  if (cleaned === attachmentId) return cleaned.slice(0, 80)
  let h = 0
  for (let i = 0; i < attachmentId.length; i++) h = ((h * 31) + attachmentId.charCodeAt(i)) | 0
  return (cleaned.slice(0, 40) + '-' + (h >>> 0).toString(36)).slice(0, 80)
}

export const stagedPath = (dir: string, key: string, attachmentId: string, mediaType: string): string =>
  join(dir, `${key}-${idFragment(attachmentId)}.${mediaExtFor(mediaType)}`)

async function resolveMediaBytes(ref: MediaRefLike, readMedia?: MediaReader): Promise<Uint8Array | null> {
  if (ref.data instanceof Uint8Array) return ref.data
  if (typeof ref.data === 'string' && ref.data !== '') {
    try { return Buffer.from(ref.data.replace(DATA_URI_RE, ''), 'base64') } catch { return null }
  }
  if (readMedia) {
    try { const data = await readMedia(ref); if (data) return data } catch { /* fall through */ }
  }
  if (typeof ref.path === 'string' && ref.path !== '') {
    try { return await readFile(ref.path) } catch { return null }
  }
  return null
}

export async function stageMedia(opts: {
  dir: string; key: string; items: readonly MediaRefLike[]; readMedia?: MediaReader
  maxItems?: number; maxImageBytes: number; maxFileBytes: number
}): Promise<StageResult> {
  const staged: StagedImage[] = [], stagedIds: string[] = [], lines: string[] = []
  let skipped = 0
  const budget = Math.max(0, opts.maxItems ?? 8)
  if (budget > 0 && opts.items.length > 0) {
    await mkdir(opts.dir, { recursive: true })
    for (const ref of opts.items) {
      if (staged.length >= budget) { skipped += opts.items.length - staged.length - skipped; break }
      const normType = normalizeMediaType(ref.mediaType)
      const kind = mediaKindFor(normType)
      const label = ref.name ?? ref.attachmentId
      if (kind === null) { skipped++; lines.push(`[attachment skipped: "${label}" unsupported type ${ref.mediaType}]`); continue }
      const cap = kind === 'image' ? opts.maxImageBytes : opts.maxFileBytes
      const capLabel = kind === 'image' ? 'mediaMaxBytes' : 'mediaMaxFileBytes'
      if (typeof ref.bytes === 'number' && ref.bytes > cap) { skipped++; lines.push(`[${kind} skipped: "${label}" exceeds ${capLabel}]`); continue }
      const data = await resolveMediaBytes(ref, opts.readMedia)
      if (!data) { skipped++; lines.push(`[${kind} unavailable: "${label}" could not be read from attachment storage]`); continue }
      if (data.byteLength > cap) { skipped++; lines.push(`[${kind} skipped: "${label}" exceeds ${capLabel}]`); continue }
      const path = stagedPath(opts.dir, opts.key, ref.attachmentId, normType)
      await writeFile(path, data)
      const w = ref.width ?? 0, h = ref.height ?? 0, bytes = ref.bytes ?? data.byteLength
      staged.push({ path, name: label, width: w, height: h, bytes, attachmentId: ref.attachmentId, kind, mediaType: normType })
      stagedIds.push(ref.attachmentId)
      lines.push(kind === 'image'
        ? `[image attached: "${label}" — staged at ${path} (${w}x${h}, ${bytes} bytes). Inspect it using the view_file tool with AbsolutePath: "${path}"]`
        : `[${kind} attached: "${label}" (${normType}, ${bytes} bytes) — staged at ${path}. Inspect it using read_file with Path: "${path}"]`)
    }
  }
  return { promptSuffix: lines.join('\n'), staged, stagedIds, skipped }
}

export async function stageImages(opts: {
  dir: string; key: string; images: readonly ImageRefLike[]; readImage: ImageReader; maxImages: number; maxBytes: number
}): Promise<StageResult> {
  return stageMedia({
    dir: opts.dir, key: opts.key, items: opts.images,
    readMedia: (r) => opts.readImage(r as ImageRefLike),
    maxItems: opts.maxImages, maxImageBytes: opts.maxBytes, maxFileBytes: opts.maxBytes,
  })
}

export async function sweepDir(dir: string, ttlMs: number, now = Date.now()): Promise<number> {
  if (ttlMs <= 0) return 0
  let entries: string[]
  try { entries = await readdir(dir) } catch { return 0 }
  let removed = 0
  for (const name of entries) {
    const full = join(dir, name)
    try {
      const st = await stat(full)
      if (st.isFile() && now - st.mtimeMs > ttlMs) { await unlink(full); removed++ }
    } catch { /* ignore */ }
  }
  return removed
}

export const defaultMediaDir = (stateDir: string): string => join(stateDir, 'media')
