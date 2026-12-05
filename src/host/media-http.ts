// HTTP auth, RFC 9110 Range, HEAD, ETag/304, and download streaming helpers for local media routes.
import { createReadStream, type Stats } from 'node:fs'
import { basename } from 'node:path'

export interface HttpResponseLike { writeHead(status: number, headers: Record<string, string | number>): unknown; end(body?: unknown): unknown; on?(event: string, listener: (...args: unknown[]) => void): unknown }
export interface HttpRequestLike { url?: string; method?: string; headers?: Record<string, string | string[] | undefined> }
export interface ConnectionTrustLike { requestRejection(request: { readonly headers: Record<string, string | string[] | undefined> }): 401 | 403 | undefined }
export type ParsedByteRange = { start: number; end: number } | 'unsatisfiable' | null

const DESKTOP_ORIGIN_RE = /^(?:dsh-app|app|vscode-webview):\/\//i, BYTES_PREFIX_RE = /^bytes=/i, DIGITS_RE = /^\d+$/
const NON_ASCII_RE = /[^\x20-\x7e]/g, QUOTE_SLASH_RE = /["\\]/g, RFC5987_RE = /['()*]/g

export function headerFirst(req: HttpRequestLike, name: string): string {
  const headers = req.headers
  if (!headers) return ''
  const target = name.toLowerCase()
  let val = headers[target]
  if (val === undefined) for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === target && v !== undefined) { val = v; break }
  const raw = Array.isArray(val) ? val[0] : val
  return typeof raw === 'string' ? raw.trim() : ''
}

function stripPort(hostHeader: string): string {
  const first = hostHeader.split(',')[0]?.trim().toLowerCase() ?? ''
  if (!first) return ''
  if (first.startsWith('[')) { const end = first.indexOf(']'); return end >= 0 ? first.slice(0, end + 1) : first }
  const colon = first.lastIndexOf(':')
  return colon > 0 ? first.slice(0, colon) : first
}

const normalizeHostWithPort = (h: string): string => (h.split(',')[0] ?? '').trim().toLowerCase()
export const isDesktopOrigin = (origin: string): boolean => DESKTOP_ORIGIN_RE.test(origin)
export const isLoopbackHostname = (hostname: string): boolean => { const h = hostname.trim().toLowerCase(); return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1' }

export function authorizePluginRequest(req: HttpRequestLike, connection?: ConnectionTrustLike): 401 | 403 | undefined {
  if (connection && typeof connection.requestRejection === 'function') return connection.requestRejection({ headers: req.headers ?? {} })
  if (headerFirst(req, 'sec-fetch-site').toLowerCase() === 'cross-site') return 403
  const origin = headerFirst(req, 'origin')
  if (!origin) return undefined
  if (origin === 'null') return 403
  if (isDesktopOrigin(origin)) return undefined
  try {
    const u = new URL(origin)
    if (isLoopbackHostname(u.hostname)) return undefined
    const rawHost = headerFirst(req, 'host'), rawFwd = headerFirst(req, 'x-forwarded-host')
    const reqHost = normalizeHostWithPort(((!rawHost || isLoopbackHostname(stripPort(rawHost))) && rawFwd) || rawHost)
    return reqHost && (u.host.toLowerCase() === reqHost || u.hostname.toLowerCase() === stripPort(reqHost)) ? undefined : 403
  } catch { return 403 }
}

export function isRemoteOpenBlocked(req: HttpRequestLike): boolean {
  if (headerFirst(req, 'cf-connecting-ip') || headerFirst(req, 'cf-ray')) return true
  const origin = headerFirst(req, 'origin')
  if (origin) {
    if (origin === 'null') return true
    if (isDesktopOrigin(origin)) return false
    try { return !isLoopbackHostname(new URL(origin).hostname) } catch { return true }
  }
  const fwd = stripPort(headerFirst(req, 'x-forwarded-host')), host = stripPort(headerFirst(req, 'host'))
  if ((fwd && !isLoopbackHostname(fwd)) || (host && !isLoopbackHostname(host))) return true
  const referer = headerFirst(req, 'referer')
  if (referer && !isDesktopOrigin(referer)) try { if (!isLoopbackHostname(new URL(referer).hostname)) return true } catch { return true }
  return false
}

export function parseByteRange(rangeHeader: string, totalSize: number): ParsedByteRange {
  const trimmed = rangeHeader.trim()
  if (!BYTES_PREFIX_RE.test(trimmed)) return null
  if (totalSize <= 0) return 'unsatisfiable'
  const firstSpec = (trimmed.slice(6).split(',')[0] ?? '').trim(), dash = firstSpec.indexOf('-')
  if (dash < 0) return null
  const startRaw = firstSpec.slice(0, dash).trim(), endRaw = firstSpec.slice(dash + 1).trim()
  if (!startRaw) {
    if (!DIGITS_RE.test(endRaw)) return 'unsatisfiable'
    const suffix = Number.parseInt(endRaw, 10)
    return Number.isFinite(suffix) && suffix > 0 ? { start: Math.max(0, totalSize - suffix), end: totalSize - 1 } : 'unsatisfiable'
  }
  if (!DIGITS_RE.test(startRaw)) return 'unsatisfiable'
  const start = Number.parseInt(startRaw, 10)
  if (!Number.isFinite(start) || start < 0 || start >= totalSize) return 'unsatisfiable'
  if (!endRaw) return { start, end: totalSize - 1 }
  if (!DIGITS_RE.test(endRaw)) return 'unsatisfiable'
  const parsedEnd = Number.parseInt(endRaw, 10)
  return Number.isFinite(parsedEnd) && parsedEnd >= start ? { start, end: Math.min(parsedEnd, totalSize - 1) } : 'unsatisfiable'
}

export function buildContentDisposition(filePath: string, download: boolean): string {
  if (!download) return 'inline'
  const rawName = basename(filePath) || 'download'
  return `attachment; filename="${rawName.replace(NON_ASCII_RE, '_').replace(QUOTE_SLASH_RE, '_')}"; filename*=UTF-8''${encodeURIComponent(rawName).replace(RFC5987_RE, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`
}

function pipeToRes(res: HttpResponseLike, stream: ReturnType<typeof createReadStream>): void {
  stream.on('error', () => { try { res.end() } catch { /* ignore */ } })
  res.on?.('close', () => { try { stream.destroy() } catch { /* ignore */ } })
  // @ts-ignore HttpResponseLike wraps Node ServerResponse
  stream.pipe(res)
}

export function sendMediaStream(
  req: HttpRequestLike, res: HttpResponseLike, filePath: string, contentType: string, st: Pick<Stats, 'size' | 'mtimeMs'>,
  opts: { download?: boolean; cacheTag?: string; extraHeaders?: Record<string, string | number> } = {},
): void {
  const totalSize = st.size, isHead = (req.method ?? 'GET').toUpperCase() === 'HEAD'
  const etag = `"${totalSize.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}${opts.cacheTag ? '-' + opts.cacheTag : ''}"`
  const lastModified = new Date(st.mtimeMs).toUTCString()
  const commonHeaders: Record<string, string | number> = {
    'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600', 'Content-Disposition': buildContentDisposition(filePath, opts.download === true),
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'ETag': etag, 'Last-Modified': lastModified, 'X-Content-Type-Options': 'nosniff',
    ...(opts.extraHeaders ?? {}),
  }
  const rangeHeader = headerFirst(req, 'range'), inm = headerFirst(req, 'if-none-match')
  if (!rangeHeader && inm && inm.split(',').some((t) => { const s = t.trim(); return s === etag || s === '*' })) {
    res.writeHead(304, { 'ETag': etag, 'Last-Modified': lastModified, 'Cache-Control': 'private, max-age=3600' }); res.end(); return
  }
  if (rangeHeader) {
    const parsed = parseByteRange(rangeHeader, totalSize)
    if (parsed === 'unsatisfiable') { res.writeHead(416, { 'Content-Range': `bytes */${totalSize}`, 'Content-Type': 'text/plain' }); res.end(isHead ? undefined : 'requested range not satisfiable'); return }
    if (parsed !== null) {
      res.writeHead(206, { 'Content-Type': contentType, 'Content-Range': `bytes ${parsed.start}-${parsed.end}/${totalSize}`, 'Content-Length': parsed.end - parsed.start + 1, ...commonHeaders })
      if (isHead) { res.end(); return }
      return pipeToRes(res, createReadStream(filePath, parsed))
    }
  }
  res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': totalSize, ...commonHeaders })
  if (isHead || totalSize === 0) { res.end(); return }
  pipeToRes(res, createReadStream(filePath))
}
