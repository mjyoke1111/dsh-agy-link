// Browser-compatible video/image preparation and bounded disk cache via FFmpeg/FFprobe.
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { statSafe } from '../common/fast-io.ts'

export type VideoCompatPlan = 'passthrough' | 'remux' | 'transcode'
export interface ProbeVideoSummary { videoCodec: string; pixFmt: string; audioCodec: string; faststart: boolean }
export interface MediaTranscodeDeps {
  findBinaries?: () => { ffmpeg: string | null; ffprobe: string | null }
  runProbe?: (ffprobeBin: string, filePath: string) => Promise<ProbeVideoSummary | null>
  runFfmpeg?: (ffmpegBin: string, args: readonly string[], timeoutMs: number) => Promise<{ ok: boolean; stderr: string }>
}
export interface PreparedMedia {
  filePath: string; contentType: string; size: number; mtimeMs: number
  transcoded: boolean; mode: 'original' | 'remux' | 'transcode' | 'image-compat' | 'fallback'; cacheTag?: string
}

const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.webm', '.mov', '.mkv', '.ogv', '.avi', '.flv', '.wmv'])
const IMAGE_COMPAT_EXTS = new Set(['.tif', '.tiff', '.heic', '.heif'])
const BROWSER_COMPAT_MP4_AUDIO = new Set(['', 'aac', 'mp3', 'opus'])
const BROWSER_COMPAT_WEBM_VIDEO = new Set(['vp8', 'vp9', 'av1']), BROWSER_COMPAT_WEBM_AUDIO = new Set(['', 'opus', 'vorbis'])
const FFMPEG_NAME_RE = /ffmpeg/i
const MAX_PROBE_CACHE = 512, DEFAULT_TRANSCODE_TIMEOUT_MS = 120_000, DEFAULT_CACHE_MAX_BYTES = 512 * 1024 * 1024, DEFAULT_CACHE_TTL_MS = 7 * 24 * 3_600_000

const probeCache = new Map<string, ProbeVideoSummary | null>()
const inFlightJobs = new Map<string, Promise<PreparedMedia | null>>()
let cachedBins: { ffmpeg: string | null; ffprobe: string | null } | null = null

export const isTranscodableVideoExt = (ext: string): boolean => VIDEO_EXTS.has(ext.toLowerCase())
export const isCompatImageExt = (ext: string): boolean => IMAGE_COMPAT_EXTS.has(ext.toLowerCase())
const testExecutable = (cmd: string): boolean => { try { return spawnSync(cmd, ['-version'], { timeout: 3000, windowsHide: true, stdio: 'ignore' }).status === 0 } catch { return false } }

function findWinGetFfmpegBinary(name: 'ffmpeg.exe' | 'ffprobe.exe'): string | null {
  if (process.platform !== 'win32') return null
  if (process.env.LOCALAPPDATA) {
    const pkgRoot = join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages')
    try {
      for (const pkg of readdirSync(pkgRoot)) {
        if (!FFMPEG_NAME_RE.test(pkg)) continue
        const pkgDir = join(pkgRoot, pkg), direct = join(pkgDir, 'bin', name)
        if (statSafe(direct)) return direct
        for (const sub of readdirSync(pkgDir)) { const nested = join(pkgDir, sub, 'bin', name); if (statSafe(nested)) return nested }
      }
    } catch { /* ignore */ }
  }
  const fallback = join('C:\\ffmpeg\\bin', name)
  return statSafe(fallback) ? fallback : null
}

export function findFfmpegBinaries(): { ffmpeg: string | null; ffprobe: string | null } {
  if (cachedBins !== null) return cachedBins
  const isWin = process.platform === 'win32'
  return (cachedBins = {
    ffmpeg: testExecutable('ffmpeg') ? 'ffmpeg' : (isWin ? findWinGetFfmpegBinary('ffmpeg.exe') : null),
    ffprobe: testExecutable('ffprobe') ? 'ffprobe' : (isWin ? findWinGetFfmpegBinary('ffprobe.exe') : null),
  })
}

export function inspectMp4Faststart(filePath: string): boolean {
  let fd = -1
  try {
    const st = statSafe(filePath)
    if (!st?.isFile() || st.size < 16) return true
    fd = openSync(filePath, 'r')
    const header = Buffer.allocUnsafe(16)
    let offset = 0, seenMdat = false
    for (let i = 0; i < 64 && offset + 8 <= st.size; i++) {
      const read = readSync(fd, header, 0, Math.min(16, st.size - offset), offset)
      if (read < 8) break
      let boxSize = header.readUInt32BE(0)
      const boxType = header.toString('ascii', 4, 8)
      if (boxSize === 1) { if (read < 16) break; boxSize = header.readUInt32BE(8) * 0x100000000 + header.readUInt32BE(12) }
      else if (boxSize === 0) boxSize = st.size - offset
      if (boxType === 'moov') return !seenMdat
      if (boxType === 'mdat') seenMdat = true
      if (boxSize < 8) break
      offset += boxSize
    }
    return !seenMdat
  } catch { return true } finally { if (fd >= 0) try { closeSync(fd) } catch { /* ignore */ } }
}

export function classifyVideoCompat(ext: string, probe: ProbeVideoSummary | null, forceCompat: boolean): VideoCompatPlan {
  if (forceCompat) return 'transcode'
  const lower = ext.toLowerCase()
  if (!probe) return lower === '.mp4' || lower === '.webm' || lower === '.ogv' ? 'passthrough' : 'transcode'
  const v = probe.videoCodec.toLowerCase(), p = probe.pixFmt.toLowerCase(), a = probe.audioCodec.toLowerCase()
  if (lower === '.webm') return BROWSER_COMPAT_WEBM_VIDEO.has(v) && p === 'yuv420p' && BROWSER_COMPAT_WEBM_AUDIO.has(a) ? 'passthrough' : 'transcode'
  if (v === 'h264' && p === 'yuv420p' && BROWSER_COMPAT_MP4_AUDIO.has(a)) return (lower === '.mp4' || lower === '.m4v') && probe.faststart ? 'passthrough' : 'remux'
  return 'transcode'
}

function runCaptured(bin: string, args: readonly string[], stream: 'stdout' | 'stderr', maxLen: number, timeoutMs: number): Promise<{ ok: boolean; text: string }> {
  return new Promise((resolve) => {
    let text = '', settled = false
    const done = (ok: boolean): void => { if (!settled) { settled = true; resolve({ ok, text }) } }
    let child: ReturnType<typeof spawn>
    try { child = spawn(bin, [...args], { windowsHide: true, stdio: stream === 'stdout' ? ['ignore', 'pipe', 'ignore'] : ['ignore', 'ignore', 'pipe'] }) }
    catch (err) { text = String(err); return done(false) }
    const timer = setTimeout(() => { try { child.kill() } catch { /* ignore */ }; text += '\ntimed out'; done(false) }, timeoutMs)
    timer.unref?.()
    child[stream]?.on('data', (chunk: Buffer) => { if (text.length < maxLen) text += chunk.toString('utf8') })
    child.on('error', (err) => { clearTimeout(timer); text += '\n' + String(err); done(false) })
    child.on('close', (code) => { clearTimeout(timer); done(code === 0) })
  })
}

async function defaultRunProbe(ffprobeBin: string, filePath: string): Promise<ProbeVideoSummary | null> {
  const { ok, text } = await runCaptured(ffprobeBin, ['-v', 'error', '-print_format', 'json', '-show_streams', filePath], 'stdout', 256_000, 10_000)
  if (!ok || !text.trim()) return null
  try {
    const streams = (JSON.parse(text) as { streams?: Array<{ codec_type?: string; codec_name?: string; pix_fmt?: string }> }).streams ?? []
    const video = streams.find((s) => s.codec_type === 'video'), audio = streams.find((s) => s.codec_type === 'audio')
    return video ? { videoCodec: String(video.codec_name ?? ''), pixFmt: String(video.pix_fmt ?? ''), audioCodec: String(audio?.codec_name ?? ''), faststart: inspectMp4Faststart(filePath) } : null
  } catch { return null }
}

const defaultRunFfmpeg = async (ffmpegBin: string, args: readonly string[], timeoutMs: number): Promise<{ ok: boolean; stderr: string }> => {
  const r = await runCaptured(ffmpegBin, args, 'stderr', 16_000, timeoutMs)
  return { ok: r.ok, stderr: r.text }
}

export function clearMediaTranscodeCachesForTest(): void { probeCache.clear(); inFlightJobs.clear(); cachedBins = null }

export async function prepareCompatibleMedia(opts: {
  filePath: string; ext: string; contentType: string; size: number; mtimeMs: number; cacheDir: string
  forceCompat?: boolean; raw?: boolean; deps?: MediaTranscodeDeps
}): Promise<PreparedMedia> {
  const { filePath, ext, contentType, size, mtimeMs, cacheDir, forceCompat = false, raw = false, deps } = opts
  const original: PreparedMedia = { filePath, contentType, size, mtimeMs, transcoded: false, mode: 'original' }
  const isVideo = !raw && isTranscodableVideoExt(ext), isImageCompat = !raw && isCompatImageExt(ext)
  if (!isVideo && !isImageCompat) return original
  const bins = (deps?.findBinaries ?? findFfmpegBinaries)()
  if (!bins.ffmpeg) return original

  let targetExt: '.mp4' | '.png', targetMime: string, mode: 'remux' | 'transcode' | 'image-compat'
  if (isImageCompat) { targetExt = '.png'; targetMime = 'image/png'; mode = 'image-compat' }
  else {
    const probeKey = `${filePath}|${size}|${Math.floor(mtimeMs)}`
    let probe: ProbeVideoSummary | null
    if (forceCompat) probe = null
    else if (probeCache.has(probeKey)) probe = probeCache.get(probeKey) ?? null
    else {
      probe = bins.ffprobe ? await (deps?.runProbe ?? defaultRunProbe)(bins.ffprobe, filePath) : null
      if (probeCache.size >= MAX_PROBE_CACHE) { const oldest = probeCache.keys().next().value; if (oldest !== undefined) probeCache.delete(oldest) }
      probeCache.set(probeKey, probe)
    }
    const plan = classifyVideoCompat(ext, probe, forceCompat)
    if (plan === 'passthrough') return original
    targetExt = '.mp4'; targetMime = 'video/mp4'; mode = plan
  }

  const hash = createHash('sha256').update(`${filePath}|${size}|${Math.floor(mtimeMs)}|${mode}|v1`).digest('hex').slice(0, 24)
  const outPath = join(cacheDir, `${hash}${targetExt}`), existing = statSafe(outPath)
  if (existing?.isFile() && existing.size > 0) {
    try { const now = new Date(); utimesSync(outPath, now, now) } catch { /* ignore */ }
    return { filePath: outPath, contentType: targetMime, size: existing.size, mtimeMs: existing.mtimeMs, transcoded: true, mode, cacheTag: hash.slice(0, 10) }
  }
  let job = inFlightJobs.get(hash)
  if (!job) {
    job = (async (): Promise<PreparedMedia | null> => {
      mkdirSync(cacheDir, { recursive: true })
      const tmpPath = join(cacheDir, `.${hash}.${process.pid}.${Date.now()}.tmp${targetExt}`)
      const args = mode === 'image-compat'
        ? ['-y', '-v', 'error', '-i', filePath, '-frames:v', '1', tmpPath]
        : mode === 'remux'
          ? ['-y', '-v', 'error', '-i', filePath, '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', tmpPath]
          : ['-y', '-v', 'error', '-i', filePath, '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-movflags', '+faststart', '-f', 'mp4', tmpPath]
      const run = await (deps?.runFfmpeg ?? defaultRunFfmpeg)(bins.ffmpeg!, args, DEFAULT_TRANSCODE_TIMEOUT_MS)
      const tmpStat = run.ok ? statSafe(tmpPath) : null
      if (!tmpStat?.isFile() || tmpStat.size <= 0) { try { rmSync(tmpPath, { force: true }) } catch { /* ignore */ }; return null }
      try {
        try { renameSync(tmpPath, outPath) } catch { if (!statSafe(outPath)) throw new Error('rename failed'); try { rmSync(tmpPath, { force: true }) } catch { /* ignore */ } }
        const finalStat = statSafe(outPath)
        return finalStat ? { filePath: outPath, contentType: targetMime, size: finalStat.size, mtimeMs: finalStat.mtimeMs, transcoded: true, mode, cacheTag: hash.slice(0, 10) } : null
      } catch { try { rmSync(tmpPath, { force: true }) } catch { /* ignore */ }; return null }
    })().finally(() => { if (inFlightJobs.get(hash) === job) inFlightJobs.delete(hash) })
    inFlightJobs.set(hash, job)
  }
  return (await job) ?? { ...original, mode: 'fallback' }
}

export async function sweepMediaCache(cacheDir: string, maxBytes = DEFAULT_CACHE_MAX_BYTES, ttlMs = DEFAULT_CACHE_TTL_MS): Promise<number> {
  if (!statSafe(cacheDir)?.isDirectory()) return 0
  let removed = 0
  const now = Date.now(), entries: Array<{ path: string; size: number; mtimeMs: number }> = []
  try {
    for (const name of readdirSync(cacheDir)) {
      const full = join(cacheDir, name), st = statSafe(full)
      if (!st?.isFile()) continue
      if ((name.startsWith('.') && now - st.mtimeMs > 10 * 60_000) || (ttlMs > 0 && now - st.mtimeMs > ttlMs)) {
        try { rmSync(full, { force: true }); removed++ } catch { /* ignore */ }
      } else entries.push({ path: full, size: st.size, mtimeMs: st.mtimeMs })
    }
    let total = entries.reduce((sum, e) => sum + e.size, 0)
    if (maxBytes > 0 && total > maxBytes) {
      entries.sort((a, b) => a.mtimeMs - b.mtimeMs)
      for (const ent of entries) {
        if (total <= maxBytes) break
        try { rmSync(ent.path, { force: true }); total -= ent.size; removed++ } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }
  return removed
}
