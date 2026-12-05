import type { Translator } from '../hooks/useTranslation.ts';
import { h } from '../react.ts';
import { S } from '../styles.ts';
import { Button } from '../ui/Button.ts';
import { Spinner } from '../ui/Spinner.ts';
import { ROW_GAP_8 } from './helpers.ts';

const BOX_STYLE = {
	marginTop: '8px', padding: '10px 12px', background: 'var(--agy-bg-subbox)',
	borderRadius: '7px', border: '1px solid var(--agy-border-subbox)',
} as const;

export interface InlineEditorOptions {
	key: string;
	value: string;
	placeholder: string;
	ariaLabel: string;
	saveLabel: string;
	cancelLabel: string;
	busy: boolean;
	onChange: (next: string) => void;
	onSave: () => void;
	onCancel: () => void;
}

export function renderInlineEditor(_t: Translator, opts: InlineEditorOptions): unknown {
	return h('div', { key: opts.key, style: BOX_STYLE },
		h('div', { style: ROW_GAP_8 },
			h('input', {
				style: S.input, value: opts.value, placeholder: opts.placeholder, 'aria-label': opts.ariaLabel,
				onChange: (e: { target: { value: string } }) => opts.onChange(e.target.value),
			}),
			h(Button, { variant: 'primary', className: 'agy-btn', disabled: opts.busy, onClick: () => opts.onSave() },
				...(opts.busy ? [Spinner(), opts.saveLabel] : [opts.saveLabel])),
			h(Button, { variant: 'default', className: 'agy-btn', onClick: () => opts.onCancel() }, opts.cancelLabel),
		));
}
