// Local media/asset route handler with confinement, pre-stat guards, and compat transcoding.
import { createReadStream, readdirSync, realpathSync, type Stats } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir, tmpdir } from 'node:os'
import { statSafe } from '../common/fast-io.ts'
import { isSensitivePath } from '../common/sensitive-paths.ts'
import { authorizePluginRequest, isRemoteOpenBlocked, sendMediaStream, type ConnectionTrustLike, type HttpRequestLike, type HttpResponseLike } from './media-http.ts'
import { executeOpenInSystem, handleOpenFileWithDeps, spawnDetachedOpener } from './media-open.ts'
import { prepareCompatibleMedia, type MediaTranscodeDeps } from './media-transcode.ts'

export { authorizePluginRequest, executeOpenInSystem, isRemoteOpenBlocked, spawnDetachedOpener, type ConnectionTrustLike, type HttpRequestLike, type HttpResponseLike }

export interface MediaRequestOptions {
  workspaceRoot?: string; workspaceRoots?: string | readonly string[]; connection?: ConnectionTrustLike
  cacheDir?: string; transcodeDeps?: MediaTranscodeDeps
}
interface ResolvedMediaTarget { filePath: string; ext: string; contentType: string; st: Stats; download: boolean; compat: boolean; raw: boolean }

const MIME_MAP: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.avif': 'image/avif',
  '.tif': 'image/tiff', '.tiff': 'image/tiff', '.heic': 'image/heic', '.heif': 'image/heif',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.flv': 'video/x-flv', '.wmv': 'video/x-ms-wmv',
  '.ogv': 'video/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.aac': 'audio/aac', '.flac': 'audio/flac', '.opus': 'audio/opus', '.pdf': 'application/pdf',
  '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
}
const IS_WIN = process.platform === 'win32'
const SKIP_DIRS = new Set(['node_modules', '.git', '.cache', '.venv', 'dist', 'build', '.idea', '.vscode', '.next', '.nuxt', 'Library'])
const WSL_UNC_RE = /^\\\\(?:wsl\.localhost|wsl\$)\\/i, WSL_SLASH_RE = /^\/\/(?:wsl\.localhost|wsl\$)\//i
const WIN_DRIVE_RE = /^[A-Za-z]:/, WIN_SLASH_DRIVE_RE = /^\/[A-Za-z]:/, WIN_LEAD_DRIVE_RE = /^\/+([A-Za-z]:)/
const UNIX_TOP_RE = /^(?:Users|home|private|tmp|var|opt|Applications)\//, MNT_RE = /^\/mnt\/([a-zA-Z])\/(.*)$/
const MULTI_LEAD_SLASH_RE = /^\/{2,}[^/]/, LEAD_SLASHES_RE = /^\/+/, STRIP_LEAD_RE = /^[/\\]+/
const QUERY_HASH_RE = /[?#]/, PATH_SPLIT_RE = /[/\\]/, WIN_ROOT_RE = /^[A-Za-z]:\\?$/, ASSET_PREFIX_RE = /^\/plugins\/agy-link\/assets\/?/

const safeDecodeUri = (s: string): string | null => { try { return decodeURIComponent(s) } catch { return null } }
const realOrResolve = (p: string): string => { try { return realpathSync(p) } catch { return resolve(p) } }
const toRoots = (roots?: string | readonly string[]): string[] =>
  typeof roots === 'string' ? (roots ? [roots] : []) : Array.isArray(roots) ? roots.filter((r) => typeof r === 'string' && r !== '') : []
const isUnderRoot = (target: string, root: string): boolean => {
  const t = IS_WIN ? target.toLowerCase() : target, r = IS_WIN ? root.toLowerCase() : root
  return t === r || t.startsWith(r.endsWith(sep) ? r : r + sep)
}
const textErr = (res: HttpResponseLike, status: number, msg: string): null => { res.writeHead(status, { 'Content-Type': 'text/plain' }); res.end(msg); return null }
const isFlag = (v: string | null): boolean => v === '1' || v === 'true'
const isAbsoluteLocalPath = (p: string): boolean => (IS_WIN && (WIN_DRIVE_RE.test(p) || p.startsWith('\\\\'))) || (!IS_WIN && p.startsWith('/'))

export const isCrossOriginBlocked = (req: HttpRequestLike, connection?: ConnectionTrustLike): boolean => authorizePluginRequest(req, connection) !== undefined
export const collapseLeadingSlashes = (p: string): string => (MULTI_LEAD_SLASH_RE.test(p) ? '/' + p.replace(LEAD_SLASHES_RE, '') : p)

export function isRemoteUncPath(p: string): boolean {
  const s = p.trim()
  return s.startsWith('\\\\') ? !WSL_UNC_RE.test(s) : s.startsWith('//') ? !WSL_SLASH_RE.test(s) : false
}

export function isConfinementAllowed(filePath: string, workspaceRoots?: string | readonly string[]): boolean {
  if (isSensitivePath(filePath) || isRemoteUncPath(filePath)) return false
  if (workspaceRoots === undefined) return true
  const rawRoots = toRoots(workspaceRoots)
  if (rawRoots.length === 0) return false
  const realTarget = realOrResolve(filePath)
  return !isSensitivePath(realTarget) && !isRemoteUncPath(realTarget) && rawRoots.some((r) => isUnderRoot(realTarget, realOrResolve(r)))
}

export function isDisallowedAbsoluteTarget(rawPath: string, workspaceRoots?: string | readonly string[]): boolean {
  if (!rawPath || typeof rawPath !== 'string') return false
  const parsed = parseRawMediaUri(rawPath.trim())
  if (parsed === null) return false
  const cleanPath = parsed.split(QUERY_HASH_RE)[0] ?? parsed
  if (isRemoteUncPath(cleanPath)) return true
  if (!isAbsoluteLocalPath(cleanPath)) return false
  if (isSensitivePath(cleanPath)) return true
  if (workspaceRoots === undefined) return false
  const rawRoots = toRoots(workspaceRoots)
  if (rawRoots.length === 0) return true
  const normTarget = resolve(cleanPath)
  for (const r of rawRoots) {
    if (isUnderRoot(normTarget, resolve(r))) return false
    try { if (isUnderRoot(normTarget, realpathSync(r))) return false } catch { /* missing root */ }
  }
  return !(!IS_WIN && cleanPath.startsWith('/') && !cleanPath.startsWith('//') && cleanPath.split('/').length <= 2)
}

function parseRawMediaUri(raw: string): string | null {
  let p = raw.startsWith('~/') || raw.startsWith('~\\') ? join(homedir(), raw.slice(2)) : raw
  if (p.startsWith('file://')) {
    let converted: string | null = null
    try { converted = fileURLToPath(p) } catch { /* fallback */ }
    if (converted !== null) p = collapseLeadingSlashes(converted)
    else {
      const decoded = safeDecodeUri(p.slice(7))
      if (decoded === null) return null
      p = decoded
      if (IS_WIN) {
        if (WIN_SLASH_DRIVE_RE.test(p)) p = p.slice(1)
        else if (p.startsWith('wsl.localhost/')) p = '\\\\' + p.replaceAll('/', '\\')
        else if (p.startsWith('/wsl.localhost/')) p = '\\\\' + p.slice(1).replaceAll('/', '\\')
      } else if (!p.startsWith('/') && UNIX_TOP_RE.test(p)) p = '/' + p
      p = collapseLeadingSlashes(p)
    }
  }
  if (IS_WIN) {
    p = p.replace(WIN_LEAD_DRIVE_RE, '$1')
    const mnt = MNT_RE.exec(p)
    if (mnt) p = `${mnt[1]!.toUpperCase()}:\\${mnt[2]!.replaceAll('/', '\\')}`
    else if (p.startsWith('/home/')) p = `\\\\wsl.localhost\\Ubuntu\\${p.replaceAll('/', '\\')}`
  }
  if (p.includes('%')) { const decoded = safeDecodeUri(p); if (decoded !== null) p = decoded }
  return p
}

function searchInDirectory(dir: string, targetRel: string, baseName: string, maxDepth: number, depth = 0): string | null {
  if (depth > maxDepth) return null
  try {
    const entries = readdirSync(dir, { withFileTypes: true })
    for (const ent of entries) if (ent.isFile() && (ent.name === targetRel || ent.name === baseName)) return join(dir, ent.name)
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.') || SKIP_DIRS.has(ent.name)) continue
      const sub = join(dir, ent.name)
      if (targetRel && statSafe(join(sub, targetRel))) return join(sub, targetRel)
      const found = searchInDirectory(sub, targetRel, baseName, maxDepth, depth + 1)
      if (found) return found
    }
  } catch { /* ignore */ }
  return null
}

export function resolveLocalMediaPath(rawPath: string, workspaceRoots?: string | readonly string[]): string | null {
  if (!rawPath || typeof rawPath !== 'string') return null
  const p = parseRawMediaUri(rawPath.trim())
  if (p === null) return null
  const cleanPath = p.split(QUERY_HASH_RE)[0] ?? p
  if (isRemoteUncPath(cleanPath)) return null
  if (isAbsoluteLocalPath(cleanPath)) { const r = resolve(cleanPath); if (statSafe(r)) return r }
  const roots = toRoots(workspaceRoots), strippedRel = cleanPath.replace(STRIP_LEAD_RE, '')
  const baseName = extname(cleanPath) ? cleanPath.split(PATH_SPLIT_RE).pop()! : cleanPath
  const home = roots.length ? homedir() : '', tmp = roots.length ? tmpdir() : ''
  for (const root of roots) {
    for (const cand of strippedRel !== cleanPath ? [resolve(root, cleanPath), resolve(root, strippedRel), resolve(root, baseName)] : [resolve(root, cleanPath), resolve(root, baseName)]) {
      if (statSafe(cand)) return cand
    }
    if (root !== home && root !== tmp && root !== '/' && !(IS_WIN && WIN_ROOT_RE.test(root))) {
      const found = searchInDirectory(root, strippedRel, baseName, 3)
      if (found) return found
    }
  }
  const resolved = resolve(cleanPath)
  return statSafe(resolved) ? resolved : null
}

function resolveAuthorizedMediaTarget(req: HttpRequestLike, res: HttpResponseLike, opts: MediaRequestOptions): ResolvedMediaTarget | null {
  const rejection = authorizePluginRequest(req, opts.connection)
  if (rejection !== undefined) return textErr(res, rejection, rejection === 401 ? 'authentication required' : 'cross-origin media access denied')
  let targetPath = '', download = false, compat = false, raw = false
  try {
    const sp = new URL(req.url ?? '', 'http://localhost').searchParams
    targetPath = sp.get('path') ?? sp.get('url') ?? ''
    download = isFlag(sp.get('download')); compat = isFlag(sp.get('compat')); raw = isFlag(sp.get('raw'))
  } catch { return textErr(res, 400, 'invalid url') }
  if (!targetPath) return textErr(res, 400, 'missing path query parameter')
  const roots = opts.workspaceRoots ?? opts.workspaceRoot
  if (isDisallowedAbsoluteTarget(targetPath, roots)) return textErr(res, 403, 'access denied: outside allowed workspace roots')
  const filePath = resolveLocalMediaPath(targetPath, roots), st = filePath ? statSafe(filePath) : null
  if (!filePath || !st) return textErr(res, 404, 'file not found')
  if (!st.isFile()) return textErr(res, 403, 'not a regular file')
  const ext = extname(filePath).toLowerCase(), contentType = MIME_MAP[ext] ?? 'application/octet-stream'
  if (!(contentType.startsWith('image/') || contentType.startsWith('video/') || contentType.startsWith('audio/') || contentType === 'application/pdf' || ext === '.svg')) {
    return textErr(res, 403, 'access denied: not an image')
  }
  if (!isConfinementAllowed(filePath, roots)) return textErr(res, 403, 'access denied: outside allowed workspace roots')
  return { filePath, ext, contentType, st, download, compat, raw }
}

export function handleMediaRequest(req: HttpRequestLike, res: HttpResponseLike, opts: MediaRequestOptions = {}): void {
  const target = resolveAuthorizedMediaTarget(req, res, opts)
  if (!target) return
  try { sendMediaStream(req, res, target.filePath, target.contentType, target.st, { download: target.download }) }
  catch (err) { textErr(res, 500, 'failed to read media: ' + String(err)) }
}

export async function handleMediaRequestAsync(req: HttpRequestLike, res: HttpResponseLike, opts: MediaRequestOptions = {}): Promise<void> {
  const target = resolveAuthorizedMediaTarget(req, res, opts)
  if (!target) return
  try {
    const prepared = await prepareCompatibleMedia({
      filePath: target.filePath, ext: target.ext, contentType: target.contentType, size: target.st.size, mtimeMs: target.st.mtimeMs,
      cacheDir: opts.cacheDir ?? join(tmpdir(), 'dsh-agy-media-cache'), forceCompat: target.compat,
      raw: target.raw || (target.download && !target.compat), ...(opts.transcodeDeps ? { deps: opts.transcodeDeps } : {}),
    })
    const extraHeaders: Record<string, string> | undefined = prepared.transcoded
      ? { 'X-Agy-Media-Compat': prepared.mode } : prepared.mode === 'fallback' ? { 'X-Agy-Media-Fallback': '1' } : undefined
    sendMediaStream(req, res, prepared.filePath, prepared.contentType, prepared, {
      download: target.download, ...(prepared.cacheTag ? { cacheTag: prepared.cacheTag } : {}), ...(extraHeaders ? { extraHeaders } : {}),
    })
  } catch (err) { textErr(res, 500, 'failed to prepare media: ' + String(err)) }
}

export function handleOpenFile(req: HttpRequestLike, res: HttpResponseLike, opts: { workspaceRoots?: string | readonly string[]; connection?: ConnectionTrustLike } = {}): void {
  handleOpenFileWithDeps(req, res, { resolveLocalMediaPath, isConfinementAllowed, isDisallowedAbsoluteTarget }, opts)
}

export function handleAssetRequest(req: HttpRequestLike, res: HttpResponseLike, assetDir: string): void {
  let subPath = ''
  try { subPath = new URL(req.url ?? '', 'http://localhost').pathname.replace(ASSET_PREFIX_RE, '') }
  catch { textErr(res, 400, 'invalid url'); return }
  let filePath: string
  try {
    const root = realpathSync(assetDir), real = realpathSync(resolve(root, subPath.replace(STRIP_LEAD_RE, '')))
    if (real !== root && !real.startsWith(root + sep)) { textErr(res, 403, 'forbidden'); return }
    filePath = real
  } catch { textErr(res, 404, 'asset not found'); return }
  const st = statSafe(filePath)
  if (!st) { textErr(res, 404, 'asset not found'); return }
  if (!st.isFile()) { textErr(res, 403, 'not a file'); return }
  try {
    res.writeHead(200, {
      'Content-Type': MIME_MAP[extname(filePath).toLowerCase()] ?? 'application/octet-stream', 'Content-Length': st.size,
      'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    })
    const stream = createReadStream(filePath)
    stream.on('error', () => { try { res.end() } catch { /* ignore */ } })
    // @ts-ignore
    stream.pipe(res)
  } catch (err) { textErr(res, 500, 'asset read error: ' + String(err)) }
}
