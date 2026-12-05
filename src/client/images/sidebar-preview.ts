import { NS } from '../locales.ts';
import { h, useEffect, useState } from '../react.ts';
import { translateOr } from '../i18n-bridge.ts';
import {
  buildMediaUrl, fileNameOf, isRemoteUrl, openInSystem, probeMediaError, readService,
  safeDecode, sessionCwd, shouldUseBuiltInMediaOnly, triggerBrowserDownload,
} from './media.ts';
import { openLightbox, showToast } from './lightbox.ts';
import { injectStyles } from './styles.ts';

export const SIDEBAR_VIDEO_ID = 'dsh-agy-link/video';
export const SIDEBAR_AUDIO_ID = 'dsh-agy-link/audio';
export const SIDEBAR_IMAGE_COMPAT_ID = 'dsh-agy-link/image-compat';
export const SIDEBAR_VIDEO_EXTENSIONS = ['.mp4', '.m4v', '.webm', '.mov', '.mkv', '.ogv', '.avi', '.flv', '.wmv'] as const;
export const SIDEBAR_AUDIO_EXTENSIONS = ['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.opus'] as const;
export const SIDEBAR_IMAGE_COMPAT_EXTENSIONS = ['.tif', '.tiff', '.heic', '.heif'] as const;

export interface SidebarDocumentContentLike {
  kind?: string; revision?: number; absolutePath?: string;
  loaded?: (version?: string) => void; failed?: () => void; reload?: () => void;
}
export interface SidebarDocumentSlotProps {
  resourceAddress?: string; content?: SidebarDocumentContentLike; absolutePath?: string; sessionId?: string;
}
interface DocumentPreviewsServiceLike { register?: (definition: Record<string, unknown>) => (() => void) | undefined; }
interface SidebarPreviewContextLike {
  get?: (name: string) => unknown;
  inject?: (deps: string[], apply: (scope: SidebarPreviewContextLike) => unknown) => unknown;
  effect?: (setup: () => () => void, label?: string) => unknown;
  slots?: {
    inject?: (name: string, register: () => () => void) => void;
    register?: (opts: Record<string, unknown>, Component: (props?: unknown) => unknown) => () => void;
  };
  [key: string]: unknown;
}

const RESOURCE_ADDR_RE = /^dsh-resource:\/\/file\/session\/([^/]+)\/(.*)$/i;
const WIN_REL_RE = /^[A-Za-z]:\//;
const WIN_FILE_URI_RE = /^\/[A-Za-z]:/;

export function resolveSidebarResourcePath(ctx: unknown, resourceAddress: string, metaAbsolutePath?: string): string {
  if (typeof metaAbsolutePath === 'string' && metaAbsolutePath.trim() !== '') return metaAbsolutePath.trim();
  const addr = (resourceAddress || '').trim();
  if (!addr) return '';
  const match = RESOURCE_ADDR_RE.exec(addr);
  if (match) {
    const sid = safeDecode(match[1] ?? '');
    const rel = (match[2] ?? '').split('/').map(safeDecode).join('/').replace(/\\/g, '/');
    if (WIN_REL_RE.test(rel) || rel.startsWith('/')) return rel;
    const cwd = sessionCwd(ctx, sid);
    return cwd ? `${cwd}/${rel.replace(/^\/+/, '')}` : rel;
  }
  if (addr.startsWith('file://')) {
    let p = addr.slice(7);
    if (WIN_FILE_URI_RE.test(p)) p = p.slice(1);
    return safeDecode(p).replace(/\\/g, '/');
  }
  return addr;
}

type SidebarMediaKind = 'video' | 'audio' | 'image';
const withCacheBust = (url: string, nonce: number): string => (nonce <= 0 ? url : `${url}${url.includes('?') ? '&' : '?'}_r=${nonce}`);
const mediaBtn = (action: string, label: string, onClick: () => void) =>
  h('button', { type: 'button', className: 'agy-sidebar-media-btn', 'data-agy-action': action, onClick }, label);

function createSidebarMediaRenderer(ctx: unknown, kind: SidebarMediaKind): (props?: unknown) => unknown {
  return function SidebarMediaPreview(rawProps?: unknown): unknown {
    const props = (rawProps ?? {}) as SidebarDocumentSlotProps;
    const resourceAddress = props.resourceAddress ?? '';
    const content = props.content;
    const revision = content?.revision ?? 0;
    const filePath = resolveSidebarResourcePath(ctx, resourceAddress, props.absolutePath ?? content?.absolutePath);
    const fileName = fileNameOf(filePath, resourceAddress || kind);

    const [compatAttempted, setCompatAttempted] = useState(false);
    const [loading, setLoading] = useState(true);
    const [transcoding, setTranscoding] = useState(false);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const [nonce, setNonce] = useState(0);

    useEffect(() => { injectStyles(); }, []);
    useEffect(() => { setCompatAttempted(false); setLoading(true); setTranscoding(false); setErrorMsg(null); setNonce(0); }, [resourceAddress, revision]);

    const mediaSrc = filePath ? withCacheBust(buildMediaUrl(filePath, kind === 'video' && compatAttempted ? { compat: true } : undefined), nonce) : '';
    const handleLoaded = (): void => { setLoading(false); setTranscoding(false); setErrorMsg(null); content?.loaded?.(String(revision)); };
    const handleFailure = (url: string): void => {
      setLoading(false); setTranscoding(false);
      setErrorMsg(translateOr('lightbox.unavailableHint', 'The file may still be generating, may have moved, or needs an external app.'));
      content?.failed?.();
      void probeMediaError(url).then((detail) => setErrorMsg(detail));
    };
    const handleVideoError = (): void => {
      if (!compatAttempted && filePath && !isRemoteUrl(filePath)) { setCompatAttempted(true); setLoading(true); setTranscoding(true); setErrorMsg(null); return; }
      handleFailure(mediaSrc);
    };
    const handleReload = (): void => {
      setCompatAttempted(false); setLoading(true); setTranscoding(false); setErrorMsg(null);
      setNonce((n) => n + 1);
      content?.reload?.();
    };
    const handleCopyPath = (): void => {
      if (!filePath || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
      void navigator.clipboard.writeText(filePath).then(() => showToast(translateOr('lightbox.pathCopied', 'File path copied to the clipboard'))).catch(() => {});
    };
    const handleOpenInApp = (): void => {
      if (!filePath) return;
      void openInSystem(filePath, false).then((r) => showToast(
        r.ok ? translateOr('lightbox.openedInApp', 'Opened in the system app')
          : translateOr('lightbox.openFailed', 'Could not open: {error}', { error: r.error || translateOr('lightbox.unknownError', 'unknown error') }),
      ));
    };

    const builtInOnly = shouldUseBuiltInMediaOnly();
    const toolbar = h(
      'div', { className: 'agy-sidebar-media-bar' },
      h('span', { className: 'agy-sidebar-media-name', title: filePath }, fileName),
      h(
        'div', { className: 'agy-sidebar-media-actions' },
        kind !== 'audio' && filePath ? mediaBtn('fullscreen', translateOr('sidebarMedia.fullscreen', 'Fullscreen'), () => openLightbox(mediaSrc, fileName, filePath)) : null,
        filePath ? mediaBtn('download', translateOr('sidebarMedia.download', 'Download'), () => triggerBrowserDownload(filePath, fileName)) : null,
        filePath ? mediaBtn('copy-path', translateOr('sidebarMedia.copyPath', 'Copy path'), handleCopyPath) : null,
        filePath && !builtInOnly ? mediaBtn('open', translateOr('sidebarMedia.openInApp', 'Open in app'), handleOpenInApp) : null,
      ),
    );

    const mediaNode = !filePath || errorMsg !== null ? null
      : kind === 'video' ? h('video', { className: 'agy-sidebar-media-video', src: mediaSrc, controls: true, playsInline: true, preload: 'metadata', onLoadedMetadata: handleLoaded, onLoadedData: handleLoaded, onError: handleVideoError })
      : kind === 'audio' ? h('audio', { className: 'agy-sidebar-media-audio', src: mediaSrc, controls: true, preload: 'metadata', onLoadedMetadata: handleLoaded, onCanPlay: handleLoaded, onError: () => handleFailure(mediaSrc) })
      : h('img', { className: 'agy-sidebar-media-img', src: mediaSrc, alt: fileName, onLoad: handleLoaded, onError: () => handleFailure(mediaSrc) });

    const statusBanner = errorMsg !== null
      ? h('div', { className: 'agy-sidebar-media-error' },
          h('div', { className: 'agy-sidebar-media-error-title' }, translateOr('lightbox.unavailableTitle', 'Preview unavailable')),
          h('div', { className: 'agy-sidebar-media-error-detail' }, errorMsg),
          h('div', { className: 'agy-sidebar-media-error-actions' },
            mediaBtn('retry', translateOr('sidebarMedia.retry', 'Reload'), handleReload),
            filePath ? mediaBtn('download', translateOr('sidebarMedia.download', 'Download'), () => triggerBrowserDownload(filePath, fileName)) : null,
          ),
        )
      : loading ? h('div', { className: 'agy-sidebar-media-status' },
          transcoding ? translateOr('sidebarMedia.transcoding', 'Transcoding to browser-compatible MP4…') : translateOr('lightbox.loading', 'Loading media…'),
        ) : null;

    return h('div', { className: 'agy-sidebar-media', 'data-agy-sidebar-media': kind }, toolbar, h('div', { className: 'agy-sidebar-media-stage' }, statusBanner, mediaNode));
  };
}

const PREVIEW_SPECS: ReadonlyArray<[string, readonly string[], string, string, SidebarMediaKind]> = [
  [SIDEBAR_VIDEO_ID, SIDEBAR_VIDEO_EXTENSIONS, 'sidebarMedia.videoTitle', 'Video Preview', 'video'],
  [SIDEBAR_AUDIO_ID, SIDEBAR_AUDIO_EXTENSIONS, 'sidebarMedia.audioTitle', 'Audio Preview', 'audio'],
  [SIDEBAR_IMAGE_COMPAT_ID, SIDEBAR_IMAGE_COMPAT_EXTENSIONS, 'sidebarMedia.imageTitle', 'Extended Image Preview', 'image'],
];

const safeCall = (fn?: () => unknown): void => { try { fn?.(); } catch { /* disposed */ } };

function registerPreviewDefinitions(ctx: SidebarPreviewContextLike): () => void {
  const registerAll = (scope: SidebarPreviewContextLike): (() => void) => {
    const previews = readService<DocumentPreviewsServiceLike>(scope, 'documentPreviews');
    if (typeof previews?.register !== 'function') return () => {};
    const disposers: Array<() => void> = [];
    for (const [id, exts, key, fallback] of PREVIEW_SPECS) {
      try {
        const d = previews.register({ id, extensions: [...exts], binaryExtensions: [...exts], priority: 'extension', title: () => translateOr(key, fallback), loading: 'renderer', wrap: false });
        if (typeof d === 'function') disposers.push(d);
      } catch (err) { console.warn('[dsh-agy-link] sidebar documentPreview registration failed:', err); }
    }
    return () => { for (const d of disposers) safeCall(d); };
  };
  if (typeof ctx.inject !== 'function') return registerAll(ctx);
  const fiber = ctx.inject(['documentPreviews'], (scope) => {
    if (typeof scope.effect !== 'function') return registerAll(scope);
    scope.effect(() => registerAll(scope), 'agy-link: sidebar documentPreviews');
    return undefined;
  }) as { dispose?: () => unknown } | undefined;
  return () => safeCall(() => fiber?.dispose?.());
}

export function installSidebarMediaPreviews(ctx: SidebarPreviewContextLike): () => void {
  const disposers: Array<() => void> = [registerPreviewDefinitions(ctx)];
  const slots = ctx.slots;
  if (typeof slots?.inject === 'function' && typeof slots?.register === 'function') {
    const renderers = PREVIEW_SPECS.map(([id, , , , kind]) => [id, createSidebarMediaRenderer(ctx, kind)] as const);
    const slotDisposers: Array<() => void> = [];
    try {
      slots.inject('sidebar.right.tab.document', () => {
        const regs = renderers.map(([key, comp]) => slots.register!({ name: 'sidebar.right.tab.document', key, locale: NS }, comp));
        const cleanup = () => { for (const d of regs.reverse()) safeCall(d); };
        slotDisposers.push(cleanup);
        return cleanup;
      });
    } catch (err) { console.warn('[dsh-agy-link] sidebar document slot registration failed:', err); }
    disposers.push(() => { for (const c of slotDisposers.splice(0)) safeCall(c); });
  }
  return () => { for (const d of disposers.reverse()) safeCall(d); };
}
