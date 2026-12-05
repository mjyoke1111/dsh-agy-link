import { translateOr } from '../i18n-bridge.ts';
import { buildMediaUrl, openLightbox } from '../images.ts';
import { hx } from './runtime.ts';
import type { MirrorCardModel } from './types.ts';

const PATH_SEP_RE = /[/\\]/;

export function ImageCardBody({ model }: { model: MirrorCardModel }): unknown {
	const prompt = model.prompt || '';
	const name = model.imageName || 'image';
	const label = prompt || name;
	const primary = model.imagePath || model.path || '';
	const paths = model.imagePaths?.length ? model.imagePaths : (primary ? [primary] : []);
	return hx('div', { className: 'agy-tv-img-wrap' },
		hx('div', { className: 'agy-tv-img-meta' },
			hx('div', { className: 'agy-tv-img-prompt', title: label }, prompt ? `"${prompt}"` : name),
			hx('div', { className: 'agy-tv-img-badges' },
				hx('span', { className: 'agy-tv-img-badge' }, model.aspectRatio || '1:1'),
				...paths.map((p, idx) => hx('span', { key: 'path-' + idx, className: 'agy-tv-img-badge', title: p }, p.split(PATH_SEP_RE).pop())))),
		...paths.map((p, idx) => {
			const url = buildMediaUrl(p);
			return hx('div', {
				key: 'img-' + idx, className: 'agy-tv-img-preview-box',
				onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation(); openLightbox(url, label, p); },
				title: translateOr('image.lightboxHint', 'Click to open lightbox'),
			}, hx('img', { className: 'agy-tv-img-thumb', src: url, alt: label, loading: 'lazy' }));
		}),
		...(paths.length === 0 && model.output ? [hx('pre', { key: 'out', className: 'agy-tv-card-content' }, model.output)] : []));
}
