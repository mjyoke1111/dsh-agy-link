import { copyFile, mkdir, open, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, resolve as resolvePath } from 'node:path'
import { statSafe } from '../../common/fast-io.ts'
import { extractImagePaths, parseImageReply } from './prompt.ts'
import { IMAGE_EXTENSIONS, type ImageAgentResult, type ImageFailureCode, type ImageInfo } from './types.ts'

const HEADER_BYTES = 512 * 1024
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const u24le = (b: Buffer, o: number) => b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16)

export function sniffImage(buf: Buffer): ImageInfo | null {
  if (buf.length >= 24 && buf.subarray(0, 8).equals(PNG_SIG)) return { mime: 'image/png', ext: '.png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
  if (buf.length >= 10 && (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a')) return { mime: 'image/gif', ext: '.gif', width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) }
  if (buf.length >= 30 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    const chunk = buf.subarray(12, 16).toString('ascii')
    if (chunk === 'VP8X') return { mime: 'image/webp', ext: '.webp', width: u24le(buf, 24) + 1, height: u24le(buf, 27) + 1 }
    if (chunk === 'VP8L' && buf[20] === 0x2f) { const bits = buf.readUInt32LE(21); return { mime: 'image/webp', ext: '.webp', width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 } }
    if (chunk === 'VP8 ') return { mime: 'image/webp', ext: '.webp', width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff }
  }
  if (buf.length >= 26 && buf[0] === 0x42 && buf[1] === 0x4d) return { mime: 'image/bmp', ext: '.bmp', width: buf.readInt32LE(18), height: Math.abs(buf.readInt32LE(22)) }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    for (let i = 2; i + 9 < buf.length;) {
      if (buf[i] !== 0xff) { i++; continue }
      const marker = buf[i + 1]!
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue }
      const len = buf.readUInt16BE(i + 2)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { mime: 'image/jpeg', ext: '.jpg', width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) }
      if (len < 2) break
      i += 2 + len
    }
  }
  return null
}

export async function readImageInfo(path: string): Promise<ImageInfo | null> {
  const fh = await open(path, 'r')
  try {
    const buf = Buffer.allocUnsafe(HEADER_BYTES)
    const { bytesRead } = await fh.read(buf, 0, HEADER_BYTES, 0)
    return sniffImage(buf.subarray(0, bytesRead))
  } finally { await fh.close() }
}

export function aspectMatches(width: number, height: number, requested: string | undefined): boolean {
  if (!requested || width <= 0 || height <= 0) return true
  const [w, h] = requested.split(':').map(Number)
  const want = (w ?? 1) / (h ?? 1)
  return Math.abs(width / height - want) / want <= 0.03
}

export interface ValidatedImage extends ImageInfo { path: string; bytes: number }

export const artifactDir = (res: ImageAgentResult): string | undefined =>
  res.conversationId ? join(res.home ?? process.env.HOME ?? homedir(), '.gemini', 'antigravity-cli', 'brain', res.conversationId) : undefined

export async function candidateArtifacts(res: ImageAgentResult, since: number): Promise<string[]> {
  const ordered: string[] = [], seen = new Set<string>()
  const push = (p: string) => { const abs = isAbsolute(p) ? p : resolvePath(p); if (!seen.has(abs)) { seen.add(abs); ordered.push(abs) } }
  const reply = parseImageReply(res.text)
  if (reply.path) push(reply.path)
  for (const p of extractImagePaths(res.text)) push(p)
  for (const call of res.toolCalls) if (call.output) for (const p of extractImagePaths(call.output)) push(p)
  const dir = artifactDir(res)
  if (dir && statSafe(dir)?.isDirectory()) {
    try {
      const fresh: Array<{ path: string; mtime: number }> = []
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (!e.isFile() || !(IMAGE_EXTENSIONS as readonly string[]).includes(extname(e.name).toLowerCase())) continue
        const abs = join(dir, e.name), st = await stat(abs)
        if (st.mtimeMs >= since - 2_000) fresh.push({ path: abs, mtime: st.mtimeMs })
      }
      for (const f of fresh.sort((a, b) => b.mtime - a.mtime)) push(f.path)
    } catch {}
  }
  return ordered
}

export async function validateArtifact(path: string, maxBytes: number, requestedRatio: string | undefined): Promise<{ ok: true; image: ValidatedImage } | { ok: false; code: ImageFailureCode; error: string }> {
  let st
  try { st = await stat(path) } catch { return { ok: false, code: 'IMAGE_NOT_FOUND', error: `artifact does not exist: ${path}` } }
  if (!st.isFile()) return { ok: false, code: 'IMAGE_INVALID', error: `artifact is not a regular file: ${path}` }
  if (st.size === 0) return { ok: false, code: 'IMAGE_INVALID', error: `artifact is empty: ${path}` }
  if (st.size > maxBytes) return { ok: false, code: 'IMAGE_INVALID', error: `artifact is larger than ${maxBytes} bytes: ${st.size}` }
  const info = await readImageInfo(path)
  if (!info) return { ok: false, code: 'IMAGE_INVALID', error: `artifact is not a supported image (png/jpeg/webp/gif/bmp): ${path}` }
  if (info.width <= 0 || info.height <= 0) return { ok: false, code: 'IMAGE_INVALID', error: `could not read image dimensions: ${path}` }
  if (!aspectMatches(info.width, info.height, requestedRatio)) return { ok: false, code: 'IMAGE_ASPECT_MISMATCH', error: `expected aspect ratio ${String(requestedRatio)}, got ${info.width}x${info.height}` }
  return { ok: true, image: { ...info, path, bytes: st.size } }
}

export async function copyArtifact(source: string, outPath: string): Promise<string> {
  const absSource = resolvePath(source), abs = isAbsolute(outPath) ? outPath : resolvePath(outPath)
  let target = abs
  try { if ((await stat(abs)).isDirectory()) target = join(abs, basename(source)) } catch {}
  if (resolvePath(target) === absSource) return absSource
  await mkdir(dirname(target), { recursive: true })
  await copyFile(source, target)
  return target
}

export function simplifyRatio(width: number, height: number): string {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))
  const d = gcd(width, height)
  return d <= 0 ? `${width}:${height}` : `${width / d}:${height / d}`
}
