import { h } from '../react.ts';
import { S } from '../styles.ts';

export interface SelectOption { value: string; label: string; }
export interface SelectProps {
	value: string;
	options: ReadonlyArray<SelectOption>;
	onChange: (e: { target?: { value?: string } }) => void;
	ariaLabel?: string;
	title?: string;
	disabled?: boolean;
	style?: Record<string, unknown>;
}

export function Select({ value, options, onChange, ariaLabel, title, disabled, style }: SelectProps): unknown {
	return h('select', {
		className: 'agy-select',
		...(ariaLabel !== undefined ? { 'aria-label': ariaLabel } : {}),
		...(title !== undefined ? { title } : {}),
		style: style ? { ...S.select!, ...style } : S.select,
		value, disabled, onChange,
	}, options.map((o) => h('option', { key: o.value, value: o.value }, o.label)));
}
