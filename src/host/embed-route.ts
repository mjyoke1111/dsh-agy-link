// Sandboxed HTML widget delivery with strict CSP and postMessage theme/resize bridge.
import { extname } from 'node:path'
import { readTextCached, statSafe } from '../common/fast-io.ts'
import {
  authorizePluginRequest, isConfinementAllowed, isDisallowedAbsoluteTarget, resolveLocalMediaPath,
  type ConnectionTrustLike, type HttpRequestLike, type HttpResponseLike,
} from './media-route.ts'

const MAX_EMBED_BYTES = 2 * 1024 * 1024
const HEAD_CLOSE_RE = /<\/head>/i
const BODY_CLOSE_RE = /<\/body>/i
const EMBED_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/
const EMBED_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' https://www.gstatic.com/antigravity/web/dev/tailwindcss.min.js",
  "style-src 'unsafe-inline'", "img-src data: blob:", "font-src data:",
  "connect-src 'none'", "form-action 'none'", "base-uri 'none'", 'sandbox allow-scripts',
].join('; ')

const textErr = (res: HttpResponseLike, status: number, msg: string): void => {
  res.writeHead(status, { 'Content-Type': 'text/plain' }); res.end(msg)
}

function buildEmbedBridgeScript(embedId: string): string {
  return `<script>(function(){var EMBED_ID = ${JSON.stringify(embedId)},raf=0;`
    + `function postHeight(){raf=0;try{var d=document.documentElement,b=document.body,h=Math.max(d?d.scrollHeight:0,b?b.scrollHeight:0,b?b.offsetHeight:0);if(h>0&&window.parent)window.parent.postMessage({type:'agy-embed-resize',id:EMBED_ID,height:h},'*');}catch(_){}}`
    + `function scheduleResize(){if(!raf&&typeof requestAnimationFrame==='function')raf=requestAnimationFrame(postHeight);}`
    + `window.addEventListener('message',function(ev){var d=ev&&ev.data;if(!d||d.type!=='agy-embed-theme')return;try{var r=document.documentElement;if(d.vars&&typeof d.vars==='object'){for(var k in d.vars){if(Object.prototype.hasOwnProperty.call(d.vars,k)&&typeof d.vars[k]==='string')r.style.setProperty(k,d.vars[k]);}}r.classList.toggle('light',!d.dark);r.classList.toggle('dark',Boolean(d.dark));window.dispatchEvent(new Event('themechange'));scheduleResize();}catch(_){}});`
    + `function boot(){scheduleResize();if(typeof ResizeObserver==='function'&&document.documentElement){new ResizeObserver(scheduleResize).observe(document.documentElement);if(document.body)new ResizeObserver(scheduleResize).observe(document.body);}setTimeout(postHeight,120);}`
    + `if(document.readyState==='loading')window.addEventListener('DOMContentLoaded',boot);else boot();window.addEventListener('load',postHeight);})();</script>`
}

export function injectEmbedBridge(html: string, embedId: string): string {
  const snippet = buildEmbedBridgeScript(embedId)
  if (HEAD_CLOSE_RE.test(html)) return html.replace(HEAD_CLOSE_RE, () => snippet + '\n</head>')
  if (BODY_CLOSE_RE.test(html)) return html.replace(BODY_CLOSE_RE, () => snippet + '\n</body>')
  return snippet + '\n' + html
}

export function handleEmbedRequest(
  req: HttpRequestLike, res: HttpResponseLike,
  opts: { workspaceRoot?: string; workspaceRoots?: string | readonly string[]; connection?: ConnectionTrustLike } = {},
): void {
  const rejection = authorizePluginRequest(req, opts.connection)
  if (rejection !== undefined) return textErr(res, rejection, rejection === 401 ? 'authentication required' : 'cross-origin embed access denied')
  let targetPath = '', embedId = 'embed'
  try {
    const u = new URL(req.url ?? '', 'http://localhost')
    targetPath = u.searchParams.get('path') ?? u.searchParams.get('url') ?? ''
    const rawId = u.searchParams.get('id') ?? 'embed'
    embedId = EMBED_ID_RE.test(rawId) ? rawId : 'embed'
  } catch { return textErr(res, 400, 'invalid url') }
  if (!targetPath) return textErr(res, 400, 'missing path query parameter')
  const roots = opts.workspaceRoots ?? opts.workspaceRoot
  if (isDisallowedAbsoluteTarget(targetPath, roots)) return textErr(res, 403, 'access denied: outside allowed workspace roots')
  const filePath = resolveLocalMediaPath(targetPath, roots)
  if (!filePath) return textErr(res, 404, 'embed artifact not found')
  const ext = extname(filePath).toLowerCase()
  if (ext !== '.html' && ext !== '.htm') return textErr(res, 403, 'access denied: only .html/.htm widgets may be embedded')
  if (!isConfinementAllowed(filePath, roots)) return textErr(res, 403, 'access denied: outside allowed workspace roots')
  const st = statSafe(filePath)
  if (!st) return textErr(res, 500, 'failed to read embed widget: ENOENT')
  if (!st.isFile()) return textErr(res, 403, 'not a regular file')
  if (st.size > MAX_EMBED_BYTES) return textErr(res, 413, 'embed widget exceeds 2MB cap')
  const rawHtml = readTextCached(filePath)
  if (rawHtml === null) return textErr(res, 500, 'failed to read embed widget')
  const body = injectEmbedBridge(rawHtml, embedId)
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body, 'utf8'),
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': EMBED_CSP,
  })
  res.end(body)
}
