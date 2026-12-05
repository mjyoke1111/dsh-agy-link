import { h } from '../react.ts';
import { uiIcon } from '../icons.ts';
import { S } from '../styles.ts';

export interface ToastNotice { text: string; type: 'success' | 'info' | 'warn' | 'error'; id: number; }
export type ToastType = ToastNotice['type'];
export type ShowToast = (text: string, type?: ToastType) => void;
export interface ToastProps { toast: ToastNotice | null; onClose: () => void; t: (key: any) => string; }

const makeBanner = (k: string) => ({ ...S.noticeBanner!, background: `var(--agy-toast-${k}-bg)`, border: `1px solid var(--agy-toast-${k}-border)`, color: `var(--agy-toast-${k}-text)` });
const BANNER_STYLES: Record<ToastType, Record<string, unknown>> = { success: makeBanner('success'), info: makeBanner('info'), warn: makeBanner('warn'), error: makeBanner('error') };
const INNER_STYLE = { display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 600 };
const CLOSE_STYLE = { background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', padding: '0 4px', opacity: 0.8, display: 'inline-flex', alignItems: 'center' };

export function Toast({ toast, onClose, t }: ToastProps): unknown {
	if (!toast) return null;
	const style = BANNER_STYLES[toast.type];
	const icon = toast.type === 'success' ? 'check' : toast.type === 'info' ? 'globe' : 'alert';
	return h('div', { style },
		h('div', { style: INNER_STYLE }, uiIcon(icon, 14, style.color as string), h('span', null, toast.text)),
		h('button', { type: 'button', style: CLOSE_STYLE, onClick: onClose, 'aria-label': t('aria.closeToast') }, uiIcon('x', 12)));
}
