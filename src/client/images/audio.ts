import { translateOr } from '../i18n-bridge.ts';
import { buildMediaUrl, fileNameOf, openInSystem, pickHrefPath, probeMediaError, shouldUseBuiltInMediaOnly, triggerBrowserDownload } from './media.ts';
import { canOpenLightboxSidebar, openLightboxSidebar, showToast } from './lightbox.ts';

const AUDIO_SVG = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';

function cardBtn(cls: string, action: string, label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.dataset.agyAction = action;
  b.textContent = label;
  b.onclick = (e) => { e.stopPropagation(); onClick(); };
  return b;
}

export function enhanceAudioLink(link: HTMLAnchorElement, rawHref: string, resolvedHref: string): void {
  link.dataset.agyAudioEnhanced = 'true';
  const pathToUse = pickHrefPath(rawHref, resolvedHref);
  const mediaUrl = buildMediaUrl(pathToUse);
  const fileName = fileNameOf(pathToUse, link.textContent || 'Audio');

  if (!link.querySelector('.agy-audio-link-icon')) {
    const badge = document.createElement('span');
    badge.className = 'agy-image-link-chip agy-chip-audio agy-audio-link-icon';
    badge.setAttribute('role', 'button');
    badge.setAttribute('tabindex', '0');
    badge.title = translateOr('audio.toggleTitle', 'Play/toggle audio player ({name})', { name: fileName });
    badge.innerHTML = `<span class="agy-image-chip-icon">${AUDIO_SVG}</span><span class="agy-image-chip-text">${translateOr('audio.listenChip', 'Listen')}</span>`;
    const toggle = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      const next = link.nextElementSibling as HTMLElement | null;
      if (next?.classList.contains('agy-audio-card')) next.style.display = next.style.display === 'none' ? 'flex' : 'none';
    };
    badge.onclick = toggle;
    badge.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') toggle(e); };
    link.appendChild(badge);
  }

  if (link.nextElementSibling?.classList.contains('agy-audio-card')) return;

  const card = document.createElement('div');
  card.className = 'agy-audio-card';
  const header = document.createElement('div');
  header.className = 'agy-audio-card-head';
  const title = document.createElement('span');
  title.className = 'agy-audio-card-title';
  title.textContent = fileName;
  title.title = pathToUse;

  const actions = document.createElement('div');
  actions.className = 'agy-audio-card-actions';
  if (canOpenLightboxSidebar()) {
    actions.appendChild(cardBtn('agy-audio-card-btn', 'sidebar', translateOr('audio.sidebarBtn', 'Sidebar'), () => {
      if (openLightboxSidebar(pathToUse)) showToast(translateOr('file.openedInSidebar', 'Opened in the sidebar: {name}', { name: fileName }));
    }));
  }
  actions.appendChild(cardBtn('agy-audio-card-btn', 'download', translateOr('audio.downloadBtn', 'Download'), () => triggerBrowserDownload(pathToUse, fileName)));
  if (!shouldUseBuiltInMediaOnly()) {
    actions.appendChild(cardBtn('agy-audio-card-open', 'open', translateOr('audio.openBtn', 'Open'), () => {
      void openInSystem(pathToUse, true).then((res) => {
        if (!res.ok) showToast(translateOr('file.openFailed', 'Could not open: {error}', { error: res.error || translateOr('file.notFound', 'file not found') }));
      });
    }));
  }
  header.append(title, actions);

  const audio = document.createElement('audio');
  audio.className = 'agy-audio-player';
  audio.controls = true;
  audio.preload = 'metadata';
  audio.src = mediaUrl;

  const errEl = document.createElement('div');
  errEl.className = 'agy-audio-card-err';
  errEl.style.display = 'none';
  audio.onerror = () => {
    errEl.style.display = 'block';
    errEl.textContent = translateOr('lightbox.unavailableTitle', 'Preview unavailable');
    void probeMediaError(mediaUrl).then((reason) => { if (card.isConnected) errEl.textContent = reason; });
  };
  audio.onloadedmetadata = () => { errEl.style.display = 'none'; };

  card.append(header, audio, errEl);
  link.insertAdjacentElement('afterend', card);
}
