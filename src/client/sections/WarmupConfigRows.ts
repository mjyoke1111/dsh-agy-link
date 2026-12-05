import type { Translator } from '../hooks/useTranslation.ts';
import { h, useState } from '../react.ts';
import type { StatusPayload } from '../status.ts';
import { S } from '../styles.ts';
import { Button } from '../ui/Button.ts';
import { Row, rowCaption } from '../ui/Row.ts';
import { ROW_6, segRow } from './helpers.ts';

export interface WarmupConfigProps {
	t: Translator; status: StatusPayload; loadingAction: string | null; setCfg: (key: string, value: unknown) => Promise<void>;
}

const WARMUP_SEP_RE = /[,，\s]+/;
const MODELS_INPUT_STYLE = { ...S.input, width: '210px', maxWidth: '100%', padding: '3px 8px', fontSize: '11.5px' } as const;
const PROBES_INPUT_STYLE = { ...S.input, width: '72px', padding: '3px 8px', fontSize: '11.5px' } as const;

export function parseWarmupModels(text: string): string[] {
	return text.split(WARMUP_SEP_RE).map((s) => s.trim()).filter(Boolean);
}

function modelsRow({ t, status, loadingAction, setCfg }: WarmupConfigProps): unknown {
	const savedList = status.warmupModels ?? [];
	const [draft, setDraft] = useState<string | null>(null);
	const value = draft ?? savedList.join(', ');
	const parsed = parseWarmupModels(value);
	const dirty = parsed.join(',') !== savedList.join(',');
	return h(Row, {
		left: rowCaption(t('config.warmupModelsLabel'), t('config.warmupModelsDesc')),
		right: h('div', { style: ROW_6 },
			h('input', { style: MODELS_INPUT_STYLE, value, placeholder: t('config.warmupModelsPlaceholder'), 'aria-label': t('config.warmupModelsLabel'), onChange: (e: { target?: { value?: string } }) => setDraft(e?.target?.value ?? '') }),
			h(Button, { variant: 'default', size: 'sm', className: 'agy-btn', disabled: loadingAction === 'config:warmupModels' || !dirty, onClick: () => void setCfg('warmupModels', parsed).then(() => setDraft(null)) }, t('config.save'))),
	});
}

function maxProbesRow({ t, status, loadingAction, setCfg }: WarmupConfigProps): unknown {
	const saved = String(status.warmupMaxProbesPerRun ?? 0);
	const [draft, setDraft] = useState<string | null>(null);
	const value = draft ?? saved;
	const num = Number.parseInt(value, 10);
	const valid = Number.isFinite(num) && num >= 0 && num <= 200;
	return h(Row, {
		left: rowCaption(t('config.warmupMaxProbes'), t('config.warmupMaxProbesDesc')),
		right: h('div', { style: ROW_6 },
			h('input', { style: PROBES_INPUT_STYLE, value, inputMode: 'numeric', 'aria-label': t('config.warmupMaxProbes'), onChange: (e: { target?: { value?: string } }) => setDraft(e?.target?.value ?? '') }),
			h(Button, { variant: 'default', size: 'sm', className: 'agy-btn', disabled: loadingAction === 'config:warmupMaxProbesPerRun' || !valid || String(num) === saved, onClick: () => void setCfg('warmupMaxProbesPerRun', num).then(() => setDraft(null)) }, t('config.save'))),
	});
}

export function warmupConfigRows(props: WarmupConfigProps): unknown[] {
	return [
		segRow(props, 'warmupWindows', 'config.warmupWindows', 'config.warmupWindowsDesc', props.status.warmupWindows ?? 'weekly', [
			{ value: 'weekly', label: props.t('config.warmupWindowWeekly') },
			{ value: '5h', label: props.t('config.warmupWindow5h') },
			{ value: 'both', label: props.t('config.warmupWindowBoth') },
		], { rowKey: 'warmup-windows' }),
		h(modelsRow, { key: 'warmup-models', ...props }),
		h(maxProbesRow, { key: 'warmup-max-probes', ...props }),
	];
}
