import { h, useEffect, useRef, reactDom } from '../react.ts';
import { win } from '../api.ts';
import { uiIcon } from '../icons.ts';
import { setOverlaySuspended } from '../scroll-guard.ts';

const HEAD_STYLE = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 18px', borderBottom: '1px solid var(--agy-border-card)', background: 'var(--agy-bg-header)', color: 'var(--agy-text-primary)' };
const CLOSE_STYLE = { background: 'var(--agy-bg-btn)', border: '1px solid var(--agy-border-btn)', color: 'var(--agy-text-btn)', cursor: 'pointer', padding: '4px 8px', borderRadius: '6px', display: 'inline-flex', alignItems: 'center' };
const BODY_STYLE = { overflowY: 'auto', overscrollBehavior: 'contain', overflowAnchor: 'none', padding: '18px', flex: '1', minHeight: 0, background: 'var(--agy-bg-panel)' };

export const portalToBody = (node: unknown): unknown => {
	const body = win.document?.body ?? (typeof document !== 'undefined' ? document.body : null);
	return body && typeof reactDom?.createPortal === 'function' ? reactDom.createPortal(node, body) : node;
};

export const agyModalStore = {
	open: false,
	listeners: new Set<() => void>(),
	setOpen(v: boolean) {
		if (agyModalStore.open === v) return;
		agyModalStore.open = v;
		setOverlaySuspended(v);
		if (typeof document !== 'undefined') document.documentElement?.classList.toggle('agy-modal-open', v);
		agyModalStore.listeners.forEach((fn) => fn());
	},
	subscribe(fn: () => void) {
		agyModalStore.listeners.add(fn);
		return () => { agyModalStore.listeners.delete(fn); };
	},
};

export const modalHostManager = {
	listeners: new Map<string, (isPrimary: boolean) => void>(),
	activeId: null as string | null,
	register(id: string, onChange: (isPrimary: boolean) => void) {
		modalHostManager.listeners.set(id, onChange);
		if (modalHostManager.activeId === null) modalHostManager.activeId = id;
		onChange(modalHostManager.activeId === id);
		return () => {
			modalHostManager.listeners.delete(id);
			if (modalHostManager.activeId === id) {
				const next = modalHostManager.listeners.keys().next().value ?? null;
				modalHostManager.activeId = next;
				if (next) try { modalHostManager.listeners.get(next)?.(true); } catch {}
			}
		};
	},
	claim(id: string) {
		if (modalHostManager.activeId === id) return;
		const prev = modalHostManager.activeId;
		modalHostManager.activeId = id;
		if (prev) try { modalHostManager.listeners.get(prev)?.(false); } catch {}
		try { modalHostManager.listeners.get(id)?.(true); } catch {}
	},
};

export interface ModalProps {
	heading: unknown;
	closeLabel: string;
	onClose: () => void;
	ariaLabelledby?: string;
	children: unknown;
}

const blockEvent = (e: Event): void => { e?.preventDefault?.(); };

function attachWheelBlock(el: HTMLElement | null): () => void {
	if (!el || typeof el.addEventListener !== 'function') return () => {};
	el.addEventListener('wheel', blockEvent, { passive: false });
	el.addEventListener('touchmove', blockEvent, { passive: false });
	return () => { el.removeEventListener?.('wheel', blockEvent); el.removeEventListener?.('touchmove', blockEvent); };
}

export function Modal({ heading, closeLabel, onClose, ariaLabelledby, children }: ModalProps): unknown {
	const scrimRef = useRef<HTMLElement | null>(null);
	const headRef = useRef<HTMLElement | null>(null);
	useEffect(() => {
		const onKey = (e: any) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
		win.addEventListener?.('keydown', onKey, true);
		return () => win.removeEventListener?.('keydown', onKey, true);
	}, []);
	useEffect(() => {
		const offScrim = attachWheelBlock(scrimRef.current);
		const offHead = attachWheelBlock(headRef.current);
		return () => { offScrim(); offHead(); };
	}, []);
	return h('div', { className: 'agy-modal-backdrop', onClick: (e: { target: unknown; currentTarget: unknown }) => { if (e.target === e.currentTarget) onClose(); } },
		h('div', { className: 'agy-modal-scrim', 'aria-hidden': true, ref: (el: HTMLElement | null) => { scrimRef.current = el; }, onClick: onClose }),
		h('div', { className: 'agy-modal-panel', role: 'dialog', 'aria-modal': true, ...(ariaLabelledby ? { 'aria-labelledby': ariaLabelledby } : {}) },
			h('div', { className: 'agy-modal-head', ref: (el: HTMLElement | null) => { headRef.current = el; }, style: HEAD_STYLE },
				heading,
				h('button', { type: 'button', title: closeLabel, 'aria-label': closeLabel, style: CLOSE_STYLE, onClick: onClose }, uiIcon('x', 14, 'var(--agy-text-btn)')),
			),
			h('div', { className: 'agy-modal-body', style: BODY_STYLE }, ...(Array.isArray(children) ? children : [children])),
		),
	);
}
