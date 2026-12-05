import { timedSignal, WRITE_TIMEOUT_MS } from '../api.ts';
import { translateOr } from '../i18n-bridge.ts';

const LOCAL_PROTOCOLS = new Set(['file:', 'dsh-app:', 'app:', 'vscode-webview:']);
const LOCAL_HOSTS = new Set(['', 'localhost', '127.0.0.1', '::1', '[::1]']);
const REMOTE_URL_RE = /^https?:\/\//i;
const IMG_EXT_RE = /\.(png|jpe?g|webp|gif|svg|bmp|ico|avif|tiff?|heic|heif)$/i;
const VIDEO_EXT_RE = /\.(mp4|m4v|webm|mov|mkv|ogv|avi|flv|wmv)$/i;
const AUDIO_EXT_RE = /\.(mp3|wav|ogg|m4a|aac|flac|opus)$/i;
const WIN_ABS_RE = /^[A-Za-z]:[\\/]/;
const FILE_EXT_RE = /\.[a-zA-Z0-9]{1,8}$/;
const QUERY_SPLIT_RE = /[?#]/;
const PATH_SEP_RE = /[/\\]/;

let builtInMediaPreviewOnlyFlag = false;

export function setBuiltInMediaPreviewOnly(enabled: boolean): void { builtInMediaPreviewOnlyFlag = enabled === true; }
export function isBuiltInMediaPreviewOnly(): boolean { return builtInMediaPreviewOnlyFlag; }

export function isRemoteClient(): boolean {
  if (typeof window === 'undefined' || !window.location) return false;
  if (LOCAL_PROTOCOLS.has((window.location.protocol || '').toLowerCase())) return false;
  return !LOCAL_HOSTS.has((window.location.hostname || '').toLowerCase());
}

export function shouldUseBuiltInMediaOnly(): boolean { return isRemoteClient() || builtInMediaPreviewOnlyFlag; }

export function getOrigin(): string {
  const o = typeof window !== 'undefined' ? window.location?.origin : undefined;
  return o && o !== 'null' && o !== 'file://' ? o : '';
}

export function isRemoteUrl(url: string): boolean { return REMOTE_URL_RE.test(url.trim()); }

export interface MediaUrlOptions { compat?: boolean; download?: boolean; raw?: boolean; }

export function buildMediaUrl(rawPath: string, opts?: MediaUrlOptions): string {
  const p = rawPath.trim();
  if (isRemoteUrl(p)) return p;
  let qs = `path=${encodeURIComponent(p)}`;
  if (opts?.compat) qs += '&compat=1';
  if (opts?.download) qs += '&download=1';
  if (opts?.raw) qs += '&raw=1';
  return `${getOrigin()}/plugins/agy-link/media?${qs}`;
}

const stripQuery = (s: string): string => (typeof s === 'string' && s ? (s.split(QUERY_SPLIT_RE)[0] ?? '') : '');
export function isImageFile(pathOrUrl: string): boolean { return IMG_EXT_RE.test(stripQuery(pathOrUrl)); }
export function isVideoFile(pathOrUrl: string): boolean { return VIDEO_EXT_RE.test(stripQuery(pathOrUrl)); }
export function isAudioFile(pathOrUrl: string): boolean { return AUDIO_EXT_RE.test(stripQuery(pathOrUrl)); }
export function isMediaFile(pathOrUrl: string): boolean {
  const c = stripQuery(pathOrUrl);
  return IMG_EXT_RE.test(c) || VIDEO_EXT_RE.test(c) || AUDIO_EXT_RE.test(c);
}

export function isLocalFilePath(pathOrUrl: string): boolean {
  if (!pathOrUrl || typeof pathOrUrl !== 'string') return false;
  const t = pathOrUrl.trim();
  if (t.startsWith('file://') || WIN_ABS_RE.test(t) || (t.startsWith('/') && !t.startsWith('//')) || t.startsWith('\\\\')) return true;
  if (REMOTE_URL_RE.test(t) || t.startsWith('#') || t.startsWith('mailto:') || t.startsWith('javascript:')) return false;
  return FILE_EXT_RE.test(t.split(QUERY_SPLIT_RE)[0] ?? '');
}

export function pickHrefPath(rawHref: string, resolvedHref: string): string {
  return rawHref.startsWith('file://') ? rawHref : (resolvedHref.startsWith('file://') ? resolvedHref : (rawHref || resolvedHref));
}

export function fileNameOf(path: string, fallback: string): string {
  return (path.split(PATH_SEP_RE).pop() || fallback).trim();
}

export function safeDecode(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

export function readService<T>(ctx: unknown, name: string): T | undefined {
  const c = ctx as ({ get?: (key: string) => unknown } & Record<string, unknown>) | null | undefined;
  if (!c) return undefined;
  try {
    const v = c.get?.(name);
    if (v !== undefined && v !== null) return v as T;
  } catch { /* absent */ }
  try {
    const d = c[name];
    return d === undefined || d === null ? undefined : (d as T);
  } catch { return undefined; }
}

export function sessionCwd(ctx: unknown, sessionId: string): string {
  if (!sessionId) return '';
  const sessions = readService<{ list?: { getSnapshot?: () => { byId?: Record<string, { cwd?: unknown }> } } }>(ctx, 'sessions');
  const cwd = sessions?.list?.getSnapshot?.()?.byId?.[sessionId]?.cwd;
  return typeof cwd === 'string' ? cwd.replace(/\\/g, '/').replace(/\/+$/, '') : '';
}

export function triggerBrowserDownload(rawPath: string, fileName?: string): void {
  if (typeof document === 'undefined' || !rawPath.trim()) return;
  const a = document.createElement('a');
  a.href = buildMediaUrl(rawPath, { download: true });
  a.download = fileName || rawPath.split(QUERY_SPLIT_RE)[0]?.split(PATH_SEP_RE).pop() || 'download';
  a.rel = 'noopener';
  a.style.display = 'none';
  (document.body ?? document.documentElement)?.appendChild(a);
  a.click();
  a.remove();
}

export async function probeMediaError(url: string): Promise<string> {
  const fallback = translateOr('lightbox.unavailableHint', 'The file may still be generating, may have moved, or needs an external app.');
  if (typeof fetch !== 'function' || !url) return fallback;
  try {
    const signal = timedSignal(WRITE_TIMEOUT_MS) as AbortSignal | undefined;
    const res = await fetch(url, { method: 'HEAD', ...(signal ? { signal } : {}) });
    if (res.status === 401) return translateOr('lightbox.errAuth', 'Authentication required (HTTP 401): reload DSH and sign in again.');
    if (res.status === 403) return translateOr('lightbox.errForbidden', 'Access denied (HTTP 403): path is outside allowed workspace roots or blocked by origin policy.');
    if (res.status === 404) return translateOr('lightbox.errNotFound', 'File not found (HTTP 404): it may still be generating or was moved.');
    if (res.status >= 500) return translateOr('lightbox.errServer', 'Server failed to read or transcode the media (HTTP {status}).', { status: res.status });
    if (res.ok) return translateOr('lightbox.errCodec', 'This browser cannot decode the video codec directly. Try downloading the original file.');
    return fallback;
  } catch { return fallback; }
}

export async function openInSystem(rawPath: string, reveal = false): Promise<{ ok: boolean; path?: string; error?: string }> {
  try {
    const url = `${getOrigin()}/plugins/agy-link/open?path=${encodeURIComponent(rawPath.trim())}${reveal ? '&reveal=1' : ''}`;
    const signal = timedSignal(WRITE_TIMEOUT_MS) as AbortSignal | undefined;
    const res = await fetch(url, { method: 'POST', ...(signal ? { signal } : {}) });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; path?: string; error?: string };
    return res.ok ? (data as { ok: boolean; path?: string; error?: string }) : { ok: false, error: data?.error ?? `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}
