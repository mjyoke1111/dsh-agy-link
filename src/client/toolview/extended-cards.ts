import { translateOr } from '../i18n-bridge.ts';
import { buildMediaUrl, openLightbox } from '../images.ts';
import { clip, trimTrailingBlankLines, tr, type Translate } from './format.ts';
import { ensureExtendedToolStyles } from './extended-styles.ts';
import { hx } from './runtime.ts';
import type { MirrorCardModel } from './types.ts';

export function ExtendedCardBody({ model, t }: { model: MirrorCardModel; t?: Translate }): unknown {
	ensureExtendedToolStyles();
	const badges = model.badges ?? [];
	const outText = model.output ? trimTrailingBlankLines(model.output) : undefined;
	const shot = model.imagePath || model.imagePaths?.[0];
	const shotUrl = shot ? buildMediaUrl(shot) : null;
	return hx('div', { className: 'agy-tv-ext-wrap' },
		badges.length > 0 ? hx('div', { className: 'agy-tv-ext-badges' },
			...badges.map((b, i) => hx('span', { key: 'b-' + i, className: 'agy-tv-ext-badge', 'data-tone': b.tone ?? 'neutral' }, b.label))) : null,
		model.url ? hx('div', { className: 'agy-tv-ext-url' }, model.url) : null,
		model.brief ? hx('pre', { className: 'agy-tv-ext-brief' }, clip(model.brief, 8000)) : null,
		shotUrl && shot ? hx('div', { className: 'agy-tv-ext-shot' },
			hx('div', {
				className: 'agy-tv-img-preview-box',
				onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation(); openLightbox(shotUrl, model.title, shot); },
				title: translateOr('image.lightboxHint', 'Click to open lightbox'),
			}, hx('img', { className: 'agy-tv-img-thumb', src: shotUrl, alt: model.title, loading: 'lazy' }))) : null,
		outText !== undefined
			? hx('pre', { className: 'agy-tv-card-content' }, clip(outText, 16000))
			: (!model.brief && !shotUrl ? hx('pre', { className: 'agy-tv-card-content' }, tr(t, 'tv.noDetail', '(no detail)')) : null));
}
