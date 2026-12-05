import { observeBodyMutations } from '../dom-observer.ts';
import { isInteractionLocked, onScrollSettle } from '../scroll-guard.ts';
import { translateOr } from '../i18n-bridge.ts';
import {
  buildMediaUrl, fileNameOf, getOrigin, isAudioFile, isImageFile, isLocalFilePath, isVideoFile,
  openInSystem, pickHrefPath, readService, safeDecode, sessionCwd, shouldUseBuiltInMediaOnly,
} from './media.ts';
import { enhanceAudioLink } from './audio.ts';
import { openLightbox, setLightboxSidebarOpener, showToast } from './lightbox.ts';
import { hasRelevantMutation } from './mutation-filter.ts';
import { injectStyles } from './styles.ts';

const DOCUMENT_PREVIEW_TAB = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview';
const ALT_MD_ATTR = 'data-agy-alt-md';
const ALT_SPAN_SEL = 'span[class*="imageAlt"], span[class*="_imageAlt_"]';
const UNENHANCED_ALT_SEL = 'span[class*="imageAlt"]:not([data-agy-enhanced="true"]), span[class*="_imageAlt_"]:not([data-agy-enhanced="true"])';
const UNSCANNED_ALT_SEL = 'span[class*="imageAlt"]:not([data-agy-alt-scanned]):not([data-agy-enhanced]), span[class*="_imageAlt_"]:not([data-agy-alt-scanned]):not([data-agy-enhanced])';
const MD_CONTAINER_SEL = 'div[class*="_markdown_"], [data-markdown-variant]';
const UNSCANNED_LINK_SEL = 'a[href]:not([data-agy-link-scanned]):not([data-agy-link-enhanced]):not([data-agy-video-enhanced]):not([data-agy-audio-enhanced]):not([data-agy-file-enhanced])';
const REWRITE_IMG_SEL = 'img[src*="/plugins/agy-link/media"]:not([data-agy-origin-rewritten])';

const WIN_FILE_URI_RE = /^\/[A-Za-z]:/;
const DOT_SLASH_RE = /^(?:\.\/)+/;
const LINE_HASH_RE = /#L(\d+)/;
const HTTP_RE = /^https?:\/\//i;
const PREVIEW_SUFFIX_RE = /预览$/;
const PLAY_SUFFIX_RE = /播放$/;
const MD_IMG_RE = /!\[(.*?)\]\((file:\/\/\/[^\s)]+|file:\/\/[^\s)]+|[A-Za-z]:[\\/][^\s)]+|\/home\/[^\s)]+|\/mnt\/[a-zA-Z]\/[^\s)]+|\\\\wsl\.localhost\\[^\s)]+)\)/g;
const IMG_CHIP_SVG = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px;display:inline-block;"><path d="M1 8s3-5.5 7-5.5S15 8 15 8s-3 5.5-7 5.5S1 8 1 8z"/><circle cx="8" cy="8" r="2.5"/></svg>';
const VIDEO_CHIP_SVG = '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>';

let clientContext: unknown = null;
let cachedReactPropsKey: string | null = null;

export function setClientContext(ctx: unknown): void {
  clientContext = ctx;
  if (ctx === null || ctx === undefined) setLightboxSidebarOpener(null, null);
  else setLightboxSidebarOpener(openInRightSidebar, () => clientContext !== null && canPreviewFiles(clientContext));
}

interface SidebarRightLike {
  mounted?: { getSnapshot?: () => unknown };
  openResource?: (address: string, options?: Record<string, unknown>) => void;
}
type OpenableSidebar = SidebarRightLike & { openResource: NonNullable<SidebarRightLike['openResource']> };

const encodeSegment = (s: string): string => encodeURIComponent(s).replace(/%3A/gi, ':');

function sessionFileAddress(sessionId: string, filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(DOT_SLASH_RE, '');
  return `dsh-resource://file/session/${encodeSegment(sessionId)}/${normalized.split('/').map(encodeSegment).join('/')}`;
}

export function normalizeLocalPath(raw: string): string {
  let p = raw.trim();
  if (p.startsWith('file://')) {
    p = p.slice(7);
    if (WIN_FILE_URI_RE.test(p)) p = p.slice(1);
  }
  const [pathPart] = p.split(/[?#]/);
  return safeDecode(pathPart ?? '').replace(/\\/g, '/').replace(DOT_SLASH_RE, '');
}

function sidebarRightOf(ctx: unknown): OpenableSidebar | undefined {
  const sr = readService<SidebarRightLike>(ctx, 'sidebarRight');
  return typeof sr?.openResource === 'function' ? (sr as OpenableSidebar) : undefined;
}

export function canPreviewFiles(ctx: unknown): boolean {
  const tabs = readService<{ entries?: () => readonly { id?: string }[]; get?: (kind: string) => { id?: string } | undefined }>(ctx, 'sidebarRightTabs');
  const registered = tabs?.entries?.();
  if (Array.isArray(registered) && registered.some((e) => e?.id === DOCUMENT_PREVIEW_TAB)) return true;
  return tabs?.get?.('text')?.id === DOCUMENT_PREVIEW_TAB;
}

function currentSessionId(ctx: unknown): string {
  const value = readService<{ current?: { value?: Record<string, unknown> } }>(ctx, 'uiSession')?.current?.value;
  if (value) {
    for (const k of ['key', 'sessionId', 'id']) {
      if (typeof value[k] === 'string' && value[k] !== '') return value[k] as string;
    }
  }
  const byId = readService<{ list?: { getSnapshot?: () => { byId?: Record<string, unknown> } } }>(ctx, 'sessions')?.list?.getSnapshot?.()?.byId;
  if (byId) {
    const ids = Object.keys(byId);
    if (ids.length === 1 && ids[0]) return ids[0];
  }
  return '';
}

export function openInRightSidebar(rawPath: string): boolean {
  if (clientContext === null) return false;
  const sidebarRight = sidebarRightOf(clientContext);
  if (!sidebarRight || !canPreviewFiles(clientContext)) return false;
  const mounted = sidebarRight.mounted?.getSnapshot?.();
  const sessionId = (typeof mounted === 'string' && mounted) || currentSessionId(clientContext);
  const target = normalizeLocalPath(rawPath);
  if (!sessionId || !target) return false;

  const cwd = sessionCwd(clientContext, sessionId);
  let addressPath = target;
  if (cwd) {
    const lowerCwd = cwd.toLowerCase(), lowerTarget = target.toLowerCase();
    if (lowerTarget === lowerCwd) addressPath = '';
    else if (lowerTarget.startsWith(`${lowerCwd}/`)) addressPath = target.slice(cwd.length + 1);
  }
  const line = LINE_HASH_RE.exec(rawPath);
  try {
    sidebarRight.openResource(sessionFileAddress(sessionId, addressPath), line ? { params: { line: Number(line[1]) } } : undefined);
    return true;
  } catch { return false; }
}

function getReactProps(el: HTMLElement): Record<string, unknown> | null {
  const rec = el as unknown as Record<string, unknown>;
  if (cachedReactPropsKey && cachedReactPropsKey in rec) return rec[cachedReactPropsKey] as Record<string, unknown> | null;
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps'));
  if (!key) return null;
  cachedReactPropsKey = key;
  return rec[key] as Record<string, unknown> | null;
}

const markdownTextOf = (c: HTMLElement): string => {
  const t = getReactProps(c)?.text;
  return typeof t === 'string' ? t : '';
};

function altFingerprint(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `${text.length}:${h}`;
}

function rewriteMediaOrigins(origin: string): void {
  if (!origin || origin.includes('127.0.0.1') || origin.includes('localhost')) return;
  const images = document.querySelectorAll<HTMLImageElement>(REWRITE_IMG_SEL);
  for (let i = 0; i < images.length; i++) {
    const img = images[i]!;
    if (img.src.includes('127.0.0.1')) {
      const u = new URL(img.src);
      img.src = `${origin}${u.pathname}${u.search}`;
    }
    img.dataset.agyOriginRewritten = 'true';
  }
}

function refreshChangedAltContainers(): void {
  const tracked = document.querySelectorAll<HTMLElement>(`[${ALT_MD_ATTR}]`);
  for (let i = 0; i < tracked.length; i++) {
    const c = tracked[i]!;
    if (!c.querySelector(UNENHANCED_ALT_SEL)) { c.removeAttribute(ALT_MD_ATTR); continue; }
    const next = altFingerprint(markdownTextOf(c));
    if (c.getAttribute(ALT_MD_ATTR) === next) continue;
    c.setAttribute(ALT_MD_ATTR, next);
    const spans = c.querySelectorAll<HTMLElement>(ALT_SPAN_SEL);
    for (let j = 0; j < spans.length; j++) {
      if (spans[j]!.dataset.agyEnhanced !== 'true') delete spans[j]!.dataset.agyAltScanned;
    }
  }
}

function enhanceAltSpans(): void {
  refreshChangedAltContainers();
  const unenhancedSpans = document.querySelectorAll<HTMLElement>(UNSCANNED_ALT_SEL);
  if (unenhancedSpans.length === 0) return;

  const seen = new Set<HTMLElement>();
  for (let i = 0; i < unenhancedSpans.length; i++) {
    const span = unenhancedSpans[i]!;
    const container = span.closest<HTMLElement>(MD_CONTAINER_SEL);
    if (container) seen.add(container);
    else span.dataset.agyAltScanned = 'true';
  }

  for (const container of seen) {
    const allSpans = container.querySelectorAll<HTMLElement>(ALT_SPAN_SEL);
    if (allSpans.length === 0) continue;
    const mdText = markdownTextOf(container);
    container.setAttribute(ALT_MD_ATTR, altFingerprint(mdText));
    if (!mdText) continue;

    const imgMatches: Array<{ alt: string; target: string }> = [];
    MD_IMG_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = MD_IMG_RE.exec(mdText)) !== null) imgMatches.push({ alt: m[1] ?? '', target: m[2] ?? '' });
    if (imgMatches.length === 0) {
      for (let j = 0; j < allSpans.length; j++) allSpans[j]!.dataset.agyAltScanned = 'true';
      continue;
    }

    for (let j = 0; j < allSpans.length; j++) {
      const span = allSpans[j]!;
      if (span.dataset.agyEnhanced === 'true') continue;
      span.dataset.agyAltScanned = 'true';
      const altText = (span.textContent ?? '').trim();
      const match = imgMatches.find((im) => im.alt.trim() === altText) ?? imgMatches[j];
      if (!match) continue;

      span.dataset.agyEnhanced = 'true';
      const mediaUrl = buildMediaUrl(match.target);
      const card = document.createElement('div');
      card.className = 'agy-image-card';
      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'agy-image-thumb-wrap';
      thumbWrap.title = translateOr('image.zoomHint', '{alt} (click to view full screen)', { alt: altText || 'Image' });

      const img = document.createElement('img');
      img.className = 'agy-image-thumb';
      img.src = mediaUrl;
      img.alt = altText || 'Preview';
      img.loading = 'lazy';
      img.onerror = () => { card.style.display = 'none'; span.style.display = ''; };
      thumbWrap.appendChild(img);
      card.appendChild(thumbWrap);
      if (altText) {
        const cap = document.createElement('div');
        cap.className = 'agy-image-caption';
        cap.textContent = altText;
        card.appendChild(cap);
      }
      thumbWrap.onclick = (e) => { e.stopPropagation(); openLightbox(mediaUrl, altText || 'Image Preview', match.target); };
      span.style.display = 'none';
      span.parentNode?.insertBefore(card, span);
    }
    if (!container.querySelector(UNENHANCED_ALT_SEL)) container.removeAttribute(ALT_MD_ATTR);
  }
}

function enhanceMediaLink(link: HTMLAnchorElement, rawHref: string, resolvedHref: string, kind: 'image' | 'video'): void {
  const isImg = kind === 'image';
  link.dataset[isImg ? 'agyLinkEnhanced' : 'agyVideoEnhanced'] = 'true';
  const pathToUse = pickHrefPath(rawHref, resolvedHref);
  const mediaUrl = buildMediaUrl(pathToUse);
  const linkText = (link.textContent ?? (isImg ? 'Image' : 'Video')).replace(isImg ? PREVIEW_SUFFIX_RE : PLAY_SUFFIX_RE, '').trim();
  const open = (e: Event) => { e.preventDefault(); e.stopPropagation(); openLightbox(mediaUrl, linkText, pathToUse); };

  link.addEventListener('click', (e) => { if (!(e.target as HTMLElement)?.closest?.('.agy-image-link-chip')) open(e); });
  const iconCls = isImg ? 'agy-image-link-icon' : 'agy-video-link-icon';
  if (link.querySelector(`.${iconCls}`)) return;

  const badge = document.createElement('span');
  badge.className = isImg ? `agy-image-link-chip ${iconCls}` : `agy-image-link-chip agy-chip-video ${iconCls}`;
  badge.setAttribute('role', 'button');
  badge.setAttribute('tabindex', '0');
  badge.title = isImg ? translateOr('image.previewTitle', 'Preview ({name})', { name: linkText }) : translateOr('image.playTitle', 'Play video ({name})', { name: linkText });
  badge.innerHTML = `<span class="agy-image-chip-icon">${isImg ? IMG_CHIP_SVG : VIDEO_CHIP_SVG}</span><span class="agy-image-chip-text">${isImg ? translateOr('image.previewChip', 'Preview') : translateOr('image.playChip', 'Play')}</span>`;
  badge.onclick = open;
  badge.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') open(e); };
  link.appendChild(badge);
}

function openFileOrFallback(pathToUse: string): void {
  const fileName = fileNameOf(pathToUse, pathToUse);
  if (openInRightSidebar(pathToUse)) {
    showToast(translateOr('file.openedInSidebar', 'Opened in the sidebar: {name}', { name: fileName }));
    return;
  }
  if (shouldUseBuiltInMediaOnly()) {
    showToast(translateOr('file.remoteOpenBlocked', 'Host OS app launch is disabled in remote / built-in preview mode'));
    return;
  }
  void openInSystem(pathToUse, false).then((res) => {
    showToast(res.ok
      ? translateOr('file.openedInSystem', 'Opened in the system app: {name}', { name: fileName })
      : translateOr('file.openFailed', 'Could not open: {error}', { error: res.error || translateOr('file.notFound', 'file not found') }));
  });
}

function enhanceLinks(): void {
  const links = document.querySelectorAll<HTMLAnchorElement>(UNSCANNED_LINK_SEL);
  for (let i = 0; i < links.length; i++) {
    const link = links[i]!;
    link.dataset.agyLinkScanned = 'true';
    const rawHref = link.getAttribute('href') ?? '', resolvedHref = link.href ?? '';
    if (rawHref.includes('/plugins/agy-link/embed') || resolvedHref.includes('/plugins/agy-link/embed')) continue;
    if (isImageFile(rawHref) || isImageFile(resolvedHref)) enhanceMediaLink(link, rawHref, resolvedHref, 'image');
    else if (isVideoFile(rawHref) || isVideoFile(resolvedHref)) enhanceMediaLink(link, rawHref, resolvedHref, 'video');
    else if (isAudioFile(rawHref) || isAudioFile(resolvedHref)) enhanceAudioLink(link, rawHref, resolvedHref);
    else if (rawHref.startsWith('file://') || resolvedHref.startsWith('file://') || isLocalFilePath(rawHref)) {
      link.dataset.agyFileEnhanced = 'true';
      const pathToUse = pickHrefPath(rawHref, resolvedHref);
      link.addEventListener('click', (e) => {
        if ((e.target as HTMLElement)?.closest?.('.agy-image-link-chip')) return;
        e.preventDefault();
        e.stopPropagation();
        openFileOrFallback(pathToUse);
      });
    }
  }
}

export function scanAndEnhanceImages(): void {
  if (typeof document === 'undefined' || isInteractionLocked()) return;
  rewriteMediaOrigins(getOrigin());
  enhanceAltSpans();
  enhanceLinks();
}

let imageEnhancerDispose: (() => void) | null = null;
let imageScanTimer: ReturnType<typeof setTimeout> | null = null;
let unbindImageSettle: (() => void) | null = null;
let delegatedClickListener: ((e: MouseEvent) => void) | null = null;

function scheduleImageScan(delayMs = 100): void {
  if (isInteractionLocked() || imageScanTimer !== null) return;
  imageScanTimer = setTimeout(() => { imageScanTimer = null; if (!isInteractionLocked()) scanAndEnhanceImages(); }, delayMs);
}

function handleGlobalLinkClick(e: MouseEvent): void {
  const target = e.target as HTMLElement | null;
  const a = target?.closest('a') as HTMLAnchorElement | null;
  if (!a || target?.closest?.('.agy-image-link-chip')) return;
  if (a.dataset.agyLinkEnhanced === 'true' || a.dataset.agyVideoEnhanced === 'true' || a.dataset.agyAudioEnhanced === 'true' || a.dataset.agyFileEnhanced === 'true') return;
  const rawHref = a.getAttribute('href') ?? '', resolvedHref = a.href ?? '';
  if (rawHref.includes('/plugins/agy-link/embed') || resolvedHref.includes('/plugins/agy-link/embed')) return;
  if (rawHref.startsWith('file://') || resolvedHref.startsWith('file://') || isLocalFilePath(rawHref)) {
    const pathToUse = pickHrefPath(rawHref, resolvedHref);
    if (HTTP_RE.test(pathToUse) && !pathToUse.includes('/plugins/agy-link/')) return;
    e.preventDefault();
    e.stopPropagation();
    openFileOrFallback(pathToUse);
  }
}

export function installImageEnhancer(ctx?: any): () => void {
  if (ctx) setClientContext(ctx);
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  imageEnhancerDispose?.();
  injectStyles();

  const unbindBody = observeBodyMutations(
    (mutations) => { if (!isInteractionLocked() && hasRelevantMutation(mutations)) scheduleImageScan(100); },
    () => scanAndEnhanceImages(),
  );
  unbindImageSettle = onScrollSettle(() => scheduleImageScan(100));
  delegatedClickListener = handleGlobalLinkClick;
  document.addEventListener('click', delegatedClickListener, true);

  const dispose = (): void => {
    unbindBody();
    unbindImageSettle?.(); unbindImageSettle = null;
    if (imageScanTimer !== null) { clearTimeout(imageScanTimer); imageScanTimer = null; }
    if (delegatedClickListener !== null) { document.removeEventListener('click', delegatedClickListener, true); delegatedClickListener = null; }
    if (imageEnhancerDispose === dispose) imageEnhancerDispose = null;
  };
  imageEnhancerDispose = dispose;
  return dispose;
}
