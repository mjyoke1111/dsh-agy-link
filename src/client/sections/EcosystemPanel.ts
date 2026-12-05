import type { EcosystemSnapshot } from '../../common/ecosystem-types.ts';
import { getJson, postJson } from '../api.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { uiIcon } from '../icons.ts';
import { h, useEffect, useState } from '../react.ts';
import { S } from '../styles.ts';
import { Button } from '../ui/Button.ts';
import type { ToastType } from '../ui/Toast.ts';
import { COL_4, COL_8, ELLIPSIS, ROW_BETWEEN_WRAP } from './helpers.ts';

export interface EcosystemPanelProps {
	t: Translator; currentAgent: string; loadingAction: string | null;
	setCfg: (key: string, value: unknown) => Promise<void>;
	showToast: (text: string, type?: ToastType) => void; defaultExpanded?: boolean;
}

const LIST_ROW = { display: 'flex', alignItems: 'baseline', gap: '8px', minWidth: 0, padding: '4px 8px', borderRadius: '6px', background: 'var(--agy-bg-subbox)', border: '1px solid var(--agy-border-subbox)' } as const;
const ITEM_ROW = { ...LIST_ROW, alignItems: 'center', justifyContent: 'space-between' } as const;
const ITEM_LEFT = { minWidth: 0, flex: '1 1 0' } as const;
const ITEM_TITLE = { ...ELLIPSIS, fontSize: '12px', fontWeight: 600, color: 'var(--agy-text-primary)' } as const;
const MUTED_ELLIPSIS = { ...S.muted, ...ELLIPSIS } as const;
const GROUP_HEAD = { fontWeight: 600, fontSize: '11.5px', color: 'var(--agy-text-secondary)' } as const;
const SUMMARY_LABEL = { fontSize: '11.5px', fontWeight: 600, color: 'var(--agy-text-primary)', flexShrink: 0 } as const;
const COL_3 = { display: 'flex', flexDirection: 'column', gap: '3px' } as const;
const CARD_STYLE = { ...S.card, marginTop: '4px', marginBottom: 0, ...COL_8 } as const;
const HEAD_ROW = { ...ROW_BETWEEN_WRAP, minWidth: 0 } as const;
const HEAD_LEFT = { display: 'flex', flexDirection: 'column', minWidth: 0, flex: '1 1 180px' } as const;
const HEAD_TITLE = { color: 'var(--agy-text-primary)', fontWeight: 600, fontSize: '12.5px' } as const;
const HEAD_BTNS = { display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 } as const;
const BADGES_WRAP = { display: 'flex', flexWrap: 'wrap', gap: '6px' } as const;
const BODY_STYLE = { ...COL_8, paddingTop: '4px', borderTop: '1px solid var(--agy-border-divider)' } as const;
const EXPAND_ON = { gap: '4px', color: 'var(--dsw-alias-state-business-primary, #3b82f6)' } as const;
const EXPAND_OFF = { gap: '4px', color: 'var(--agy-text-secondary)' } as const;

const renderItemRow = (key: string, title: string, desc: string | undefined, active: boolean, disabled: boolean, btnLabel: string, onClick: () => void, descTitle?: boolean): unknown =>
	h('div', { key, style: ITEM_ROW },
		h('div', { style: ITEM_LEFT }, h('div', { style: ITEM_TITLE, title }, title), desc ? h('div', { style: descTitle ? S.mutedLine : MUTED_ELLIPSIS, ...(descTitle ? { title: desc } : {}) }, desc) : null),
		h(Button, { variant: active ? 'primary' : 'default', size: 'sm', className: 'agy-btn', disabled, onClick }, btnLabel));

function renderExpandedBody(t: Translator, snap: EcosystemSnapshot, currentAgent: string, loadingAction: string | null, busyPlugin: string | null, setCfg: EcosystemPanelProps['setCfg'], onToggle: (id: string, en: boolean) => void): unknown {
	const summaryRows: unknown[] = [];
	const pushSummary = (key: string, label: string, names: readonly string[]) => {
		if (names.length > 0) summaryRows.push(h('div', { key, style: LIST_ROW }, h('span', { style: SUMMARY_LABEL }, label), h('span', { style: MUTED_ELLIPSIS }, names.join(', '))));
	};
	pushSummary('mcp', t('eco.mcp', { count: snap.mcpServers.length }), snap.mcpServers.map((m) => m.name));
	pushSummary('skills', t('eco.skills', { count: snap.skills.length }), snap.skills.map((s) => s.name));
	pushSummary('rules', t('eco.rules', { count: snap.rules.length }), snap.rules.map((r) => r.name));
	if (summaryRows.length === 0 && snap.plugins.length === 0 && snap.agents.length === 0) summaryRows.push(h('div', { key: 'empty', style: S.muted }, t('eco.empty')));
	return h('div', { style: BODY_STYLE },
		snap.plugins.length > 0 ? h('div', { style: COL_4 },
			h('div', { style: GROUP_HEAD }, t('eco.plugins', { count: snap.plugins.length })),
			...snap.plugins.map((p) => renderItemRow('pl-' + p.id, `${p.name} (${p.source})`, p.description, p.enabled, busyPlugin === p.id, t(p.enabled ? 'config.on' : 'config.off'), () => onToggle(p.id, !p.enabled)))) : null,
		snap.agents.length > 0 ? h('div', { style: COL_4 },
			h('div', { style: GROUP_HEAD }, t('eco.agents', { count: snap.agents.length })),
			...snap.agents.map((a) => {
				const active = currentAgent === a.name;
				return renderItemRow('ag-' + a.name, a.name, a.description, active, loadingAction === 'config:agent', t(active ? 'eco.activeAgent' : 'eco.useAgent'), () => void setCfg('agent', active ? '' : a.name), true);
			})) : null,
		summaryRows.length > 0 ? h('div', { style: COL_3 }, ...summaryRows) : null);
}

export function EcosystemPanel({ t, currentAgent, loadingAction, setCfg, showToast, defaultExpanded = false }: EcosystemPanelProps): unknown {
	const [expanded, setExpanded] = useState(defaultExpanded);
	const [snap, setSnap] = useState<EcosystemSnapshot | null>(null);
	const [syncing, setSyncing] = useState(false);
	const [togglingPlugin, setTogglingPlugin] = useState<string | null>(null);
	const loadSnapshot = async (): Promise<void> => {
		const data = await getJson<EcosystemSnapshot & { ok?: boolean }>('/plugins/agy-link/ecosystem');
		if (data && Array.isArray(data.plugins)) setSnap(data);
	};
	useEffect(() => { void loadSnapshot(); }, []);
	const handleSync = async (): Promise<void> => {
		setSyncing(true);
		try {
			const res = await postJson('/plugins/agy-link/ecosystem/sync', {});
			if (res && res.ok) {
				if (res.snapshot) setSnap(res.snapshot as EcosystemSnapshot);
				const r = res.report as { syncedAccounts?: unknown[]; copiedFiles?: number; removedFiles?: number } | undefined;
				showToast(t('eco.synced', { accounts: Array.isArray(r?.syncedAccounts) ? r!.syncedAccounts.length : 0, copied: r?.copiedFiles ?? 0, removed: r?.removedFiles ?? 0 }), 'success');
			} else showToast(t('eco.syncFailed'), 'warn');
		} finally { setSyncing(false); }
	};
	const handleTogglePlugin = async (id: string, enabled: boolean): Promise<void> => {
		setTogglingPlugin(id);
		try {
			const res = await postJson('/plugins/agy-link/ecosystem/plugin', { id, enabled });
			if (res && res.ok && res.snapshot) { setSnap(res.snapshot as EcosystemSnapshot); showToast(t('eco.pluginToggled', { id }), 'success'); }
			else showToast(t('eco.toggleFailed'), 'warn');
		} finally { setTogglingPlugin(null); }
	};
	const badges = snap ? [
		h('span', { key: 'pl', style: S.badgeTag }, t('eco.plugins', { count: snap.plugins.length })),
		h('span', { key: 'mcp', style: S.badgeTag }, t('eco.mcp', { count: snap.mcpServers.length })),
		h('span', { key: 'ag', style: S.badgeTag }, t('eco.agents', { count: snap.agents.length })),
		h('span', { key: 'sk', style: S.badgeTag }, t('eco.skills', { count: snap.skills.length })),
		h('span', { key: 'rl', style: S.badgeTag }, t('eco.rules', { count: snap.rules.length })),
	] : [];
	return h('div', { style: CARD_STYLE },
		h('div', { style: HEAD_ROW },
			h('div', { style: HEAD_LEFT }, h('span', { style: HEAD_TITLE }, t('eco.heading')), h('span', { style: S.mutedLine, title: t('eco.desc') }, t('eco.desc'))),
			h('div', { style: HEAD_BTNS },
				h(Button, { variant: 'primary', size: 'sm', className: 'agy-btn', disabled: syncing, onClick: () => void handleSync() }, syncing ? t('eco.syncing') : t('eco.syncNow')),
				h(Button, { variant: 'dashed', size: 'sm', style: expanded ? EXPAND_ON : EXPAND_OFF, onClick: () => { const next = !expanded; setExpanded(next); if (next && !snap) void loadSnapshot(); } },
					uiIcon(expanded ? 'chevronUp' : 'chevronDown', 10), h('span', null, expanded ? t('eco.collapse') : t('eco.expand'))))),
		badges.length > 0 ? h('div', { style: BADGES_WRAP }, ...badges) : null,
		expanded && snap ? renderExpandedBody(t, snap, currentAgent, loadingAction, togglingPlugin, setCfg, (id, en) => void handleTogglePlugin(id, en)) : null);
}
