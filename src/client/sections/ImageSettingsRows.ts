import { geminiCatalogModels, translateEffortOptions, translateModelOptions, type EffortLabels } from '../config-options.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { h } from '../react.ts';
import type { CatalogModelView, StatusPayload } from '../status.ts';
import { S } from '../styles.ts';
import { Button } from '../ui/Button.ts';
import { Row, rowCaption } from '../ui/Row.ts';
import { COL_6, ELLIPSIS, SELECT_EFFORT, selectEl } from './helpers.ts';

export const IMAGE_CLI_SAMPLE = 'dsh-agy-image -p "…" -a 16:9 -o ./image.jpg';
const IMG_ROW_STYLE = { padding: 0, borderBottom: 'none', gap: '8px 10px' } as const;
const CLI_WRAP_STYLE = { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 } as const;
const CLI_CODE_STYLE = { ...ELLIPSIS, flex: '1 1 auto', minWidth: 0, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '11px', color: 'var(--agy-text-secondary)', background: 'var(--agy-bg-subbox)', border: '1px solid var(--agy-border-subbox)', borderRadius: '5px', padding: '3px 7px' } as const;
const COPY_BTN_STYLE = { flex: '0 0 auto', whiteSpace: 'nowrap' } as const;

export function renderImageRow(
	t: Translator, status: StatusPayload, catalogModels: ReadonlyArray<CatalogModelView>,
	loadingAction: string | null, setCfg: (key: string, value: unknown) => Promise<void>, copyImageCommand: () => void, labels: EffortLabels,
): unknown {
	const model = status.imageModel ?? '', effort = status.imageEffort ?? '';
	return h('div', { style: COL_6 },
		h(Row, {
			style: IMG_ROW_STYLE, left: rowCaption(t('config.image'), t('config.imageDesc')),
			right: h('div', { style: S.cfgRowRight },
				selectEl(model, translateModelOptions(model, geminiCatalogModels(catalogModels), t('config.translateModelAuto')), loadingAction === 'config:imageModel', (v) => void setCfg('imageModel', v), t('config.imageModel'), t('config.imageModelDesc')),
				selectEl(effort, translateEffortOptions(effort, labels, model, catalogModels), loadingAction === 'config:imageEffort', (v) => void setCfg('imageEffort', v), t('config.imageEffort'), t('config.imageEffortDesc'), SELECT_EFFORT)),
		}),
		h('div', { style: CLI_WRAP_STYLE },
			h('code', { style: CLI_CODE_STYLE }, IMAGE_CLI_SAMPLE),
			h(Button, { variant: 'default', size: 'sm', className: 'agy-btn', style: COPY_BTN_STYLE, onClick: copyImageCommand }, t('config.imageCopy'))));
}
