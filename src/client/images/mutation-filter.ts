const IGNORED_SEL = '.agy-image-card, .agy-image-link-chip, .agy-lightbox-backdrop, .agy-toast, .agy-modal-backdrop, script, style';
const TRACKED_MD_SEL = '[data-agy-alt-md], div[class*="_markdown_"], [data-markdown-variant]';
const RELEVANT_SEL = 'a[href], img, span[class*="imageAlt"], span[class*="_imageAlt_"], div[class*="_markdown_"], [data-markdown-variant]';

const toEl = (n: Node | null | undefined): Element | null => (!n ? null : n.nodeType === 1 ? (n as Element) : (n.parentElement ?? null));

export function hasRelevantMutation(mutations: readonly MutationRecord[]): boolean {
  for (let i = 0; i < mutations.length; i++) {
    const m = mutations[i];
    if (!m) continue;
    const targetEl = toEl(m.target);
    if (targetEl?.closest?.(IGNORED_SEL)) continue;
    if (targetEl?.closest?.(TRACKED_MD_SEL) && (m.type === 'characterData' || m.addedNodes.length > 0 || m.removedNodes.length > 0)) {
      return true;
    }
    for (let j = 0; j < m.addedNodes.length; j++) {
      const added = m.addedNodes[j];
      if (!added || added.nodeType !== 1) continue;
      const el = added as Element;
      if (el.closest?.(IGNORED_SEL)) continue;
      if (el.matches?.(RELEVANT_SEL) || el.querySelector?.(RELEVANT_SEL) !== null) return true;
    }
  }
  return false;
}
