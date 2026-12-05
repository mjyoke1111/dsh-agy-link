import { injectStyles } from './styles.ts';
import { buildMediaUrl, fileNameOf, isRemoteUrl, isVideoFile, openInSystem, probeMediaError, shouldUseBuiltInMediaOnly, triggerBrowserDownload } from './media.ts';
import { copyImageToClipboard } from './clipboard.ts';
import { translateOr } from '../i18n-bridge.ts';

let lightboxOverlay: HTMLElement | null = null;
let activeLightboxCleanup: (() => void) | null = null;
let currentLightboxImg: HTMLImageElement | null = null;
let lightboxScale = 1, lightboxTranslateX = 0, lightboxTranslateY = 0;
let isDraggingLightbox = false, dragStartX = 0, dragStartY = 0;
let sidebarOpener: ((rawPath: string) => boolean) | null = null;
let sidebarAvailability: (() => boolean) | null = null;

export function setLightboxSidebarOpener(openFn: ((rawPath: string) => boolean) | null, canOpenFn?: (() => boolean) | null): void {
  sidebarOpener = openFn;
  sidebarAvailability = canOpenFn ?? null;
}
export function canOpenLightboxSidebar(): boolean { return sidebarOpener !== null && (sidebarAvailability ? sidebarAvailability() : true); }
export function openLightboxSidebar(rawPath: string): boolean { return sidebarOpener ? sidebarOpener(rawPath) : false; }

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

const iconMarkup = (svgBody: string, label: string, srExtra = ''): string =>
  `<span class="agy-lightbox-btn-icon"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${svgBody}</svg></span><span class="agy-btn-text">${label}</span>${srExtra}`;

function iconBtn(svgBody: string, label: string, title: string, onClick: () => void, opts?: { action?: string; cls?: string; sr?: string }): HTMLButtonElement {
  const b = el('button', opts?.cls ?? 'agy-lightbox-btn');
  b.title = title;
  if (opts?.action) b.dataset.agyAction = opts.action;
  b.innerHTML = iconMarkup(svgBody, label, opts?.sr ?? '');
  b.onclick = (e) => { e.stopPropagation(); onClick(); };
  return b;
}

const SVG_ZOOM_IN = '<circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line><line x1="11" y1="8" x2="11" y2="14"></line><line x1="8" y1="11" x2="14" y2="11"></line>';
const SVG_ZOOM_OUT = '<circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line><line x1="8" y1="11" x2="14" y2="11"></line>';
const SVG_RESET = '<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"></path>';
const SVG_COPY_IMG = '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline>';
const SVG_SIDEBAR = '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><line x1="15" y1="3" x2="15" y2="21"></line>';
const SVG_DOWNLOAD = '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line>';
const SVG_OPEN = '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line>';
const SVG_REVEAL = '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>';
const SVG_COPY_PATH = '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>';
const SVG_CLOSE = '<line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line>';
const SVG_CHECK = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#34d399" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';
const SVG_ERR = '<svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="#f87171" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>';

export function showToast(message: string, duration = 2200): void {
  if (typeof document === 'undefined') return;
  document.querySelector('.agy-toast')?.remove();
  const toast = el('div', 'agy-toast');
  toast.innerHTML = SVG_CHECK;
  toast.appendChild(el('span', undefined, message));
  document.body.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('show'));
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 250);
  }, duration);
}

function flashBtn(btn: HTMLButtonElement, restoreHtml: string): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return () => {
    if (timer) clearTimeout(timer);
    btn.innerHTML = `<span class="agy-btn-text">${translateOr('lightbox.copiedChip', '✓ Copied')}</span>`;
    timer = setTimeout(() => { btn.innerHTML = restoreHtml; timer = null; }, 1500);
  };
}

function createActionButtons(rawPath: string | undefined, isVideo: boolean, cb: {
  onZoomIn: () => void; onZoomOut: () => void; onReset: () => void; onCopyImage: () => Promise<boolean>; onClose: () => void;
}): { actions: HTMLElement; flashCopyImageCopied: () => void } {
  const actions = el('div', 'agy-lightbox-actions');
  let flashCopyImageCopied = (): void => {};

  if (!isVideo) {
    actions.append(
      iconBtn(SVG_ZOOM_IN, translateOr('lightbox.zoomInChip', 'Zoom in'), translateOr('lightbox.zoomIn', 'Zoom in'), cb.onZoomIn, { sr: '<span style="display:none">🔍+</span>' }),
      iconBtn(SVG_ZOOM_OUT, translateOr('lightbox.zoomOutChip', 'Zoom out'), translateOr('lightbox.zoomOut', 'Zoom out'), cb.onZoomOut, { sr: '<span style="display:none">🔍-</span>' }),
      iconBtn(SVG_RESET, '1:1', translateOr('lightbox.reset', 'Actual size (1:1)'), cb.onReset),
    );
    const btnCopyImg = iconBtn(SVG_COPY_IMG, translateOr('lightbox.copyImageChip', 'Copy image'), translateOr('lightbox.copyImage', 'Copy image to clipboard (Ctrl/Cmd+C)'), () => { void cb.onCopyImage(); }, { action: 'copy-image' });
    flashCopyImageCopied = flashBtn(btnCopyImg, btnCopyImg.innerHTML);
    actions.appendChild(btnCopyImg);
  }

  if (rawPath) {
    if (canOpenLightboxSidebar()) {
      actions.appendChild(iconBtn(SVG_SIDEBAR, translateOr('lightbox.sidebarChip', 'Sidebar'), translateOr('lightbox.sidebarTitle', 'Open in the DSH right sidebar'), () => {
        if (openLightboxSidebar(rawPath)) {
          showToast(translateOr('file.openedInSidebar', 'Opened in the sidebar: {name}', { name: fileNameOf(rawPath, rawPath) }));
          cb.onClose();
        }
      }, { action: 'sidebar' }));
    }
    actions.appendChild(iconBtn(SVG_DOWNLOAD, translateOr('lightbox.downloadChip', 'Download'), translateOr('lightbox.downloadTitle', 'Download original file to this device'), () => triggerBrowserDownload(rawPath), { action: 'download' }));
    if (!shouldUseBuiltInMediaOnly()) {
      actions.append(
        iconBtn(SVG_OPEN, translateOr('lightbox.openChip', 'Open'), translateOr('lightbox.openWithApp', 'Open with the default app'), () => {
          void openInSystem(rawPath, false).then((r) => showToast(r.ok ? translateOr('lightbox.openedInApp', 'Opened in the system app') : translateOr('lightbox.openFailed', 'Could not open: {error}', { error: r.error || translateOr('lightbox.unknownError', 'unknown error') })));
        }, { action: 'open' }),
        iconBtn(SVG_REVEAL, translateOr('lightbox.revealChip', 'Reveal'), translateOr('lightbox.reveal', 'Reveal in the file manager'), () => {
          void openInSystem(rawPath, true).then((r) => showToast(r.ok ? translateOr('lightbox.revealed', 'Revealed in the file manager') : translateOr('lightbox.revealFailedDetail', 'Could not reveal: {error}', { error: r.error || translateOr('lightbox.unknownError', 'unknown error') })));
        }, { action: 'reveal' }),
      );
    }
    const btnCopyPath = iconBtn(SVG_COPY_PATH, translateOr('lightbox.copyChip', 'Copy path'), translateOr('lightbox.copyPath', 'Copy the full file path'), () => {
      if (!navigator.clipboard) return;
      void navigator.clipboard.writeText(rawPath).then(() => {
        showToast(translateOr('lightbox.pathCopied', 'File path copied to the clipboard'));
        flashPath();
      }).catch(() => {});
    });
    const flashPath = flashBtn(btnCopyPath, btnCopyPath.innerHTML);
    actions.appendChild(btnCopyPath);
  }

  const closeLabel = translateOr('lightbox.closeChip', 'Close');
  actions.append(
    el('div', 'agy-lightbox-divider'),
    iconBtn(SVG_CLOSE, closeLabel, translateOr('lightbox.close', 'Close (ESC)'), cb.onClose, { cls: 'agy-lightbox-btn agy-lightbox-btn-close', sr: `<span style="display:none">✕ ${closeLabel}</span>` }),
  );
  return { actions, flashCopyImageCopied };
}

function buildErrorCard(rawPath: string | undefined, src: string, onRetry: () => void): { card: HTMLElement; setDetail: (d: string) => void } {
  const card = el('div', 'agy-lightbox-error-card');
  card.style.display = 'none';
  const icon = el('div', 'agy-lightbox-error-icon');
  icon.innerHTML = SVG_ERR;
  const hint = el('div', 'agy-lightbox-error-hint', translateOr('lightbox.unavailableHint', 'The file may still be generating, may have moved, or needs an external app.'));
  const btnRow = el('div');
  btnRow.style.cssText = 'display:flex;gap:8px;margin-top:14px;flex-wrap:wrap;justify-content:center;';

  const plainBtn = (action: string, text: string, onClick: () => void) => {
    const b = el('button', 'agy-lightbox-btn', text);
    b.dataset.agyAction = action;
    b.onclick = (e) => { e.stopPropagation(); onClick(); };
    return b;
  };
  btnRow.appendChild(plainBtn('retry', translateOr('lightbox.retryChip', 'Retry'), onRetry));
  if (rawPath) {
    btnRow.appendChild(plainBtn('download', translateOr('lightbox.downloadChip', 'Download'), () => triggerBrowserDownload(rawPath)));
    if (!shouldUseBuiltInMediaOnly()) {
      btnRow.appendChild(plainBtn('reveal', translateOr('lightbox.revealAction', 'Reveal in the file manager'), () => {
        void openInSystem(rawPath, true).then((r) => showToast(r.ok ? translateOr('lightbox.revealed', 'Revealed in the file manager') : translateOr('lightbox.revealFailed', 'Could not locate the file')));
      }));
    }
  }
  card.append(icon, el('div', 'agy-lightbox-error-title', translateOr('lightbox.unavailableTitle', 'Preview unavailable')), el('div', 'agy-lightbox-error-desc', rawPath || src), hint, btnRow);
  return { card, setDetail: (d) => { hint.textContent = d; } };
}

export function openLightbox(src: string, title = 'Image Preview', rawPath?: string): void {
  if (typeof document === 'undefined') return;
  injectStyles();
  if (lightboxOverlay) {
    activeLightboxCleanup?.();
    activeLightboxCleanup = null;
    lightboxOverlay.remove();
    lightboxOverlay = null;
  }
  lightboxScale = 1;
  lightboxTranslateX = 0;
  lightboxTranslateY = 0;

  const isVideo = isVideoFile(rawPath || src);
  const overlay = el('div', 'agy-lightbox-backdrop');
  const header = el('div', 'agy-lightbox-header');
  header.append(el('span', 'agy-lightbox-tag', isVideo ? 'VIDEO' : 'IMG'), el('div', 'agy-lightbox-title', title));
  const body = el('div', 'agy-lightbox-body');
  const imgWrap = el('div', 'agy-lightbox-img-wrap');
  const updateTransform = () => { imgWrap.style.transform = `translate(${lightboxTranslateX}px, ${lightboxTranslateY}px) scale(${lightboxScale})`; };

  const cleanupListeners = () => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);
  };
  const closeLightbox = () => {
    cleanupListeners();
    if (activeLightboxCleanup === cleanupListeners) activeLightboxCleanup = null;
    if (lightboxOverlay === overlay) currentLightboxImg = null;
    overlay.classList.remove('open');
    setTimeout(() => { overlay.remove(); if (lightboxOverlay === overlay) lightboxOverlay = null; }, 200);
  };

  let flashCopied = (): void => {};
  const handleCopyImage = async (): Promise<boolean> => {
    if (isVideo) return false;
    const res = await copyImageToClipboard(src, currentLightboxImg);
    if (res.ok) {
      showToast(translateOr('lightbox.imageCopied', 'Image copied to the clipboard'));
      flashCopied();
      return true;
    }
    showToast(translateOr('lightbox.copyImageFailed', 'Could not copy image: {error}', { error: res.error || translateOr('lightbox.unknownError', 'unknown error') }));
    return false;
  };

  const { actions, flashCopyImageCopied } = createActionButtons(rawPath, isVideo, {
    onZoomIn: () => { lightboxScale = Math.min(lightboxScale * 1.3, 5); updateTransform(); },
    onZoomOut: () => { lightboxScale = Math.max(lightboxScale / 1.3, 0.2); updateTransform(); },
    onReset: () => { lightboxScale = 1; lightboxTranslateX = 0; lightboxTranslateY = 0; updateTransform(); },
    onCopyImage: handleCopyImage,
    onClose: closeLightbox,
  });
  flashCopied = flashCopyImageCopied;
  header.appendChild(actions);
  overlay.appendChild(header);

  const spinner = el('div', 'agy-lightbox-spinner');
  const spinnerText = el('div', 'agy-lightbox-spinner-text', translateOr('lightbox.loading', 'Loading media…'));
  spinner.append(el('div', 'agy-lightbox-spinner-ring'), spinnerText);

  let retryLoad = () => {};
  const { card: errorCard, setDetail: setErrorDetail } = buildErrorCard(rawPath, src, () => retryLoad());
  const setView = (mediaEl: HTMLElement, state: 'load' | 'ready' | 'err', label?: string) => {
    if (label) spinnerText.textContent = label;
    spinner.style.display = state === 'load' ? 'flex' : 'none';
    mediaEl.style.display = state === 'err' ? 'none' : '';
    errorCard.style.display = state === 'err' ? 'flex' : 'none';
  };

  if (isVideo) {
    const video = el('video', 'agy-lightbox-video');
    Object.assign(video, { src, controls: true, autoplay: true, loop: true, playsInline: true });
    let triedCompat = false, currentSrc = src;
    const showReady = () => setView(video, 'ready');
    video.onerror = () => {
      if (!triedCompat && rawPath && !isRemoteUrl(rawPath) && !currentSrc.includes('compat=1')) {
        triedCompat = true;
        currentSrc = buildMediaUrl(rawPath, { compat: true });
        setView(video, 'load', translateOr('lightbox.transcoding', 'Transcoding video for browser playback…'));
        video.src = currentSrc;
        try { video.load(); } catch { /* jsdom */ }
        return;
      }
      setView(video, 'err');
      void probeMediaError(currentSrc).then((r) => { if (overlay.isConnected) setErrorDetail(r); });
    };
    video.onloadedmetadata = showReady;
    video.onloadeddata = showReady;
    retryLoad = () => {
      triedCompat = false;
      currentSrc = src;
      setView(video, 'load', translateOr('lightbox.loading', 'Loading media…'));
      video.src = currentSrc;
      try { video.load(); } catch { /* jsdom */ }
    };
    imgWrap.append(spinner, video, errorCard);
  } else {
    const img = el('img', 'agy-lightbox-img');
    img.src = src;
    img.alt = title;
    currentLightboxImg = img;
    img.onerror = () => {
      setView(img, 'err');
      void probeMediaError(src).then((r) => { if (overlay.isConnected) setErrorDetail(r); });
    };
    img.onload = () => setView(img, 'ready');
    retryLoad = () => {
      setView(img, 'load', translateOr('lightbox.loading', 'Loading media…'));
      img.src = `${src}${src.includes('?') ? '&' : '?'}_r=${Date.now()}`;
    };
    imgWrap.append(spinner, img, errorCard);
  }

  body.appendChild(imgWrap);
  overlay.append(
    el('div', 'agy-lightbox-hints', isVideo ? translateOr('lightbox.hintClose', 'ESC to exit · click the backdrop to close') : translateOr('lightbox.hintZoom', 'ESC to exit · scroll to zoom · drag to pan · Ctrl/Cmd+C to copy')),
    body,
  );
  overlay.onclick = (e) => { if (e.target === overlay || e.target === body) closeLightbox(); };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { closeLightbox(); return; }
    if (!isVideo && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'c') {
      if (!(typeof window !== 'undefined' ? window.getSelection?.()?.toString() : '')) {
        e.preventDefault();
        void handleCopyImage();
      }
    }
  };
  const onMouseMove = (e: MouseEvent) => {
    if (!isDraggingLightbox) return;
    lightboxTranslateX = e.clientX - dragStartX;
    lightboxTranslateY = e.clientY - dragStartY;
    updateTransform();
  };
  const onMouseUp = () => {
    if (isDraggingLightbox) { isDraggingLightbox = false; body.classList.remove('grabbing'); }
  };
  if (!isVideo) {
    body.onmousedown = (e) => {
      isDraggingLightbox = true;
      dragStartX = e.clientX - lightboxTranslateX;
      dragStartY = e.clientY - lightboxTranslateY;
      body.classList.add('grabbing');
    };
    body.onwheel = (e) => {
      e.preventDefault();
      lightboxScale = Math.max(0.2, Math.min(lightboxScale * (e.deltaY < 0 ? 1.15 : 0.87), 5));
      updateTransform();
    };
  }
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);
  activeLightboxCleanup = cleanupListeners;
  document.body.appendChild(overlay);
  lightboxOverlay = overlay;
  requestAnimationFrame(() => overlay.classList.add('open'));
}
