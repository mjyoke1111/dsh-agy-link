import type { AgyLocaleKey } from '../locales.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { h } from '../react.ts';
import { S } from '../styles.ts';
import { Button } from '../ui/Button.ts';
import { Row, rowCaption } from '../ui/Row.ts';
import { segGroup } from '../ui/SegGroup.ts';
import { Select, type SelectOption } from '../ui/Select.ts';
import { Spinner } from '../ui/Spinner.ts';

export type CfgCtx = {
	t: Translator;
	loadingAction: string | null;
	setCfg: (key: string, value: unknown) => Promise<void>;
};

export const COL_10 = { display: 'flex', flexDirection: 'column', gap: '10px' } as const;
export const COL_8 = { display: 'flex', flexDirection: 'column', gap: '8px' } as const;
export const COL_6 = { display: 'flex', flexDirection: 'column', gap: '6px' } as const;
export const COL_4 = { display: 'flex', flexDirection: 'column', gap: '4px' } as const;
export const ROW_6 = { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', maxWidth: '100%' } as const;
export const ROW_8 = { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } as const;
export const ROW_GAP_8 = { display: 'flex', gap: '8px' } as const;
export const ROW_BETWEEN_WRAP = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } as const;
export const INLINE_4 = { display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0 } as const;
export const INLINE_6 = { display: 'inline-flex', alignItems: 'center', gap: '6px' } as const;
export const ELLIPSIS = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const;
export const ROW_WRAP_GAP = { gap: '10px', flexWrap: 'wrap' } as const;
export const ROW_GAP_8_10 = { gap: '8px 10px' } as const;
export const SELECT_EFFORT = { minWidth: '78px', maxWidth: '110px' } as const;
export const BTN_SM_22 = { gap: '3px', fontSize: '11px', padding: '1px 6px', height: '22px' } as const;
export const BTN_SM_22_CTR = { ...BTN_SM_22, justifyContent: 'center' } as const;
export const BTN_SM_20 = { gap: '3px', fontSize: '10.5px', padding: '1px 6px', height: '20px', flexShrink: 0 } as const;
export const BADGE_XS = { ...S.badgeTag!, gap: '3px', fontSize: '10px', padding: '1px 5px', fontWeight: 700, whiteSpace: 'nowrap', flexShrink: 0 } as const;

export const fmtHM = (d: Date): string => `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
export const fmtStamp = (ms: number): string => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()} ${fmtHM(d)}`; };
export const busyContent = (busy: boolean, busyLabel: string, icon: unknown, label: string): unknown[] => (busy ? [Spinner(), busyLabel] : [icon, ` ${label}`]);

export function segRow<T extends string | boolean>(
	ctx: CfgCtx, cfgKey: string, titleKey: AgyLocaleKey, descKey: AgyLocaleKey, current: T | undefined,
	items: ReadonlyArray<{ value: T; label: string; key?: string }>,
	opts?: { rowKey?: string; style?: Record<string, unknown>; prefix?: unknown },
): unknown {
	const disabled = ctx.loadingAction === 'config:' + cfgKey;
	const group = segGroup(items.map((it) => h(Button, {
		key: it.key ?? String(it.value), variant: current === it.value ? 'segActive' : 'seg', disabled, onClick: () => void ctx.setCfg(cfgKey, it.value),
	}, it.label)));
	return h(Row, {
		...(opts?.rowKey ? { key: opts.rowKey } : {}), ...(opts?.style ? { style: opts.style } : {}),
		left: rowCaption(ctx.t(titleKey), ctx.t(descKey)),
		right: opts?.prefix !== undefined ? h('div', { style: ROW_8 }, opts.prefix, group) : group,
	});
}

export function boolRow(ctx: CfgCtx, cfgKey: string, titleKey: AgyLocaleKey, descKey: AgyLocaleKey, value: boolean, rowKey?: string): unknown {
	return segRow(ctx, cfgKey, titleKey, descKey, value, [
		{ value: true, label: ctx.t('config.on'), key: 'on' },
		{ value: false, label: ctx.t('config.off'), key: 'off' },
	], rowKey ? { rowKey } : undefined);
}

export function selectEl(
	value: string, options: ReadonlyArray<SelectOption>, disabled: boolean, onChange: (val: string) => void,
	ariaLabel: string, title?: string, style?: Record<string, unknown>, fallback = '',
): unknown {
	return h(Select, {
		value, ariaLabel, disabled, options,
		...(title ? { title } : {}), ...(style ? { style } : {}),
		onChange: (e: { target?: { value?: string } }) => onChange(e?.target?.value ?? fallback),
	});
}
