import { h } from '../react.ts';
import { S } from '../styles.ts';

export interface RowProps { left: unknown; right: unknown; style?: Record<string, unknown>; }

const CAP_STYLE = { display: 'flex', flexDirection: 'column', minWidth: 0, flex: '1 1 180px' };
const TITLE_STYLE = { color: 'var(--agy-text-primary)', fontWeight: 600, fontSize: '12.5px' };
const ROW_STYLE = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px 12px', minWidth: 0 };

export function rowCaption(title: string, desc?: string): unknown {
	return h('div', { style: CAP_STYLE },
		h('span', { style: TITLE_STYLE }, title),
		desc !== undefined ? h('span', { style: S.mutedLine, title: desc }, desc) : null);
}

export function Row({ left, right, style }: RowProps): unknown {
	return h('div', { className: 'agy-row', style: style ? { ...ROW_STYLE, ...style } : ROW_STYLE }, left, right);
}
