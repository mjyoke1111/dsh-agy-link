import { h } from '../react.ts';
import { S } from '../styles.ts';

export type ButtonVariant = 'default' | 'primary' | 'danger' | 'ghost' | 'seg' | 'segActive' | 'pill' | 'dashed';
export type ButtonSize = 'sm' | 'md';

const GHOST = { background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer' };
const PILL = { background: 'var(--agy-bg-header)', border: '1px solid var(--agy-border-card)', borderRadius: '999px', cursor: 'pointer', padding: '3px 10px', fontSize: '11.5px', fontWeight: 600, lineHeight: 1.5, color: 'var(--agy-text-primary)', display: 'inline-flex', alignItems: 'center', gap: '6px', boxShadow: 'var(--agy-shadow-card)', flexShrink: 0, whiteSpace: 'nowrap' };
const DASHED = { width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px', marginTop: '6px', padding: '5px 10px', fontSize: '11px', fontWeight: 600, cursor: 'pointer', background: 'var(--agy-bg-subbox)', border: '1px dashed var(--agy-border-box)', borderRadius: '6px' };
const VARIANTS: Record<ButtonVariant, { md: Record<string, unknown>; sm: Record<string, unknown> }> = {
	default: { md: S.btn!, sm: S.btnSm! }, primary: { md: S.btnPrimary!, sm: S.btnSmPrimary! },
	danger: { md: S.btnDanger!, sm: S.btnDanger! }, ghost: { md: GHOST, sm: GHOST },
	seg: { md: S.segBtn!, sm: S.segBtn! }, segActive: { md: S.segBtnActive!, sm: S.segBtnActive! },
	pill: { md: PILL, sm: PILL }, dashed: { md: DASHED, sm: DASHED },
};

export interface ButtonProps {
	variant?: ButtonVariant;
	size?: ButtonSize;
	style?: Record<string, unknown>;
	className?: string;
	children?: unknown;
	[key: string]: unknown;
}

export function Button(props: ButtonProps): unknown {
	const { variant = 'default', size = 'md', style, className, children, ...rest } = props;
	const base = VARIANTS[variant][size];
	const attrs: Record<string, unknown> = { type: 'button', ...rest, style: style ? { ...base, ...style } : base };
	if (className !== undefined) attrs.className = className;
	return Array.isArray(children) ? h('button', attrs, ...children) : h('button', attrs, children);
}
