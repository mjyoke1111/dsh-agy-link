import { isInteractionLocked } from './scroll-guard.ts';
import { scanAndEnhanceImages as scanAndEnhanceImagesImpl } from './images/scanner.ts';

export { buildMediaUrl, isImageFile } from './images/media.ts';
export { openLightbox } from './images/lightbox.ts';
export { installImageEnhancer, setClientContext, openInRightSidebar } from './images/scanner.ts';

export function scanAndEnhanceImages(): void {
  if (!isInteractionLocked()) scanAndEnhanceImagesImpl();
}
