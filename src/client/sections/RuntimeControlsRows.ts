import type { Translator } from '../hooks/useTranslation.ts';
import type { AgyLocaleKey } from '../locales.ts';
import { h, useEffect, useState } from '../react.ts';
import type { StatusPayload } from '../status.ts';
import { S } from '../styles.ts';
import { Button } from '../ui/Button.ts';
import { Row, rowCaption } from '../ui/Row.ts';
import { boolRow, COL_10, ROW_6, ROW_WRAP_GAP, segRow, selectEl } from './helpers.ts';

export interface RuntimeControlsProps {
	t: Translator; status: StatusPayload; loadingAction: string | null;
	setCfg: (key: string, value: unknown) => Promise<void>;
	exclude?: { imageTool?: boolean; syncCustomizations?: boolean };
}

const ADD_DIRS_SEP_RE = /[,，\r\n]+/;
const AGENT_INPUT = { ...S.input, width: '165px', maxWidth: '100%', padding: '3px 8px', fontSize: '11.5px' } as const;
const ADD_DIRS_INPUT = { ...S.input, width: '210px', maxWidth: '100%', padding: '3px 8px', fontSize: '11.5px' } as const;
const LOCALE_LABELS = [
	['en', 'English'], ['zh', '中文'], ['es', 'Español'], ['pt-BR', 'Português (BR)'], ['ja', '日本語'], ['ko', '한국어'],
	['fr', 'Français'], ['de', 'Deutsch'], ['ru', 'Русский'], ['hi', 'हिन्दी'], ['bn', 'বাংলা'], ['ar', 'العربية'],
] as const;
const TAIL_BOOLS: ReadonlyArray<[string, AgyLocaleKey, AgyLocaleKey, (s: StatusPayload) => boolean]> = [
	['mcpSchemaDoctor', 'config.mcpSchemaDoctor', 'config.mcpSchemaDoctorDesc', (s) => s.mcpSchemaDoctor !== false],
	['btwEnabled', 'config.btwEnabled', 'config.btwEnabledDesc', (s) => s.btwEnabled !== false],
	['btwInline', 'config.btwInline', 'config.btwInlineDesc', (s) => s.btwInline === true],
	['slashCommandsEnabled', 'config.slashCommandsEnabled', 'config.slashCommandsEnabledDesc', (s) => s.slashCommandsEnabled !== false],
	['tslEnabled', 'config.tslEnabled', 'config.tslEnabledDesc', (s) => s.tslEnabled !== false],
];

export const parseAddDirs = (text: string): string[] => text.split(ADD_DIRS_SEP_RE).map((s) => s.trim()).filter(Boolean);
export const renderImageToolRow = (p: RuntimeControlsProps): unknown => boolRow(p, 'imageTool', 'config.imageTool', 'config.imageToolDesc', p.status.imageTool !== false);
export const renderSyncCustomizationsRow = (p: RuntimeControlsProps): unknown => boolRow(p, 'syncAccountCustomizations', 'config.syncCustomizations', 'config.syncCustomizationsDesc', p.status.syncAccountCustomizations !== false);

function renderTransportRow(p: RuntimeControlsProps): unknown {
	const { t, status } = p;
	const transport = status.transport === 'acp' ? 'acp' : 'cli';
	const info = status.acpStatus;
	const notes: string[] = [];
	if (info && (info.drainingProcesses ?? 0) > 0) notes.push(t('config.acpStatsDraining', { draining: info.drainingProcesses }));
	if (info && (info.strayProcesses ?? 0) > 0) notes.push(t('config.acpStatsStray', { stray: info.strayProcesses }));
	const procTotal = info ? (info.activeProcesses ?? 0) + (info.drainingProcesses ?? 0) + (info.strayProcesses ?? 0) : 0;
	const statsLabel = info ? t('config.acpStats', { procs: procTotal, sessions: info.sessions }) + (notes.length ? ' ' + notes.join(' ') : '') : '';
	return segRow(p, 'transport', 'config.transport', 'config.transportDesc', transport,
		[{ value: 'cli', label: t('config.transportCli') }, { value: 'acp', label: t('config.transportAcp') }],
		{ style: ROW_WRAP_GAP, prefix: transport === 'acp' && info ? h('span', { style: S.badgeTag, title: t('config.acpStatsHint') }, statsLabel) : null });
}

function AddDirsRow({ t, status, loadingAction, setCfg }: RuntimeControlsProps): unknown {
	const savedDirs = status.addDirs ?? [];
	const [draft, setDraft] = useState<string | null>(null);
	const value = draft ?? savedDirs.join(', ');
	const parsed = parseAddDirs(value);
	const dirty = parsed.join('\0') !== savedDirs.join('\0'), busy = loadingAction === 'config:addDirs';
	return h(Row, {
		left: rowCaption(t('config.addDirs'), t('config.addDirsDesc')),
		right: h('div', { style: ROW_6 },
			h('input', { style: ADD_DIRS_INPUT, value, placeholder: t('config.addDirsPlaceholder'), 'aria-label': t('config.addDirs'), onChange: (e: { target?: { value?: string } }) => setDraft(e?.target?.value ?? '') }),
			h(Button, { variant: 'default', size: 'sm', className: 'agy-btn', disabled: busy || !dirty, onClick: () => void setCfg('addDirs', parsed).then(() => setDraft(null)) }, t('config.save')),
			savedDirs.length > 0 ? h(Button, { variant: 'default', size: 'sm', className: 'agy-btn', disabled: busy, onClick: () => void setCfg('addDirs', []).then(() => setDraft(null)) }, t('config.clear')) : null),
	});
}

export function RuntimeControlsSection(props: RuntimeControlsProps): unknown {
	const { t, status, loadingAction, setCfg, exclude } = props;
	const [agentDraft, setAgentDraft] = useState(status.agent ?? '');
	useEffect(() => { setAgentDraft(status.agent ?? ''); }, [status.agent]);
	const savedAgent = (status.agent ?? '').trim(), agentBusy = loadingAction === 'config:agent';
	return h('div', { style: COL_10 },
		segRow(props, 'permissionMode', 'config.permissionMode', 'config.permissionModeDesc', status.permissionMode || 'skip', [
			{ value: 'skip', label: t('config.modeSkip') }, { value: 'auto', label: t('config.modeAuto') },
			{ value: 'accept-edits', label: t('config.modeAcceptEdits') }, { value: 'plan', label: t('config.modePlan') },
		], { style: ROW_WRAP_GAP }),
		boolRow(props, 'sandbox', 'config.sandbox', 'config.sandboxDesc', status.sandbox === true),
		renderTransportRow(props),
		exclude?.imageTool ? null : renderImageToolRow(props),
		exclude?.syncCustomizations ? null : renderSyncCustomizationsRow(props),
		boolRow(props, 'backgroundWakeup', 'config.backgroundWakeup', 'config.backgroundWakeupDesc', status.backgroundWakeup === true),
		boolRow(props, 'mcpBridge', 'config.mcpBridge', 'config.mcpBridgeDesc', status.mcpBridge === true),
		segRow(props, 'mcpBridgeScope', 'config.mcpBridgeScope', 'config.mcpBridgeScopeDesc', status.mcpBridgeScope ?? 'all',
			[{ value: 'all', label: t('config.mcpScopeAll') }, { value: 'host-only', label: t('config.mcpScopeHostOnly') }]),
		...TAIL_BOOLS.map(([key, tk, dk, get]) => boolRow(props, key, tk, dk, get(status))),
		h(Row, {
			key: 'command-locale-row', left: rowCaption(t('config.commandLocale'), t('config.commandLocaleDesc')),
			right: selectEl(status.commandLocale ?? 'auto', [{ value: 'auto', label: t('config.commandLocaleAuto') }, ...LOCALE_LABELS.map(([value, label]) => ({ value, label }))],
				loadingAction === 'config:commandLocale', (v) => void setCfg('commandLocale', v), t('config.commandLocale'), undefined, undefined, 'auto'),
		}),
		boolRow(props, 'builtInMediaPreviewOnly', 'config.builtInMediaPreviewOnly', 'config.builtInMediaPreviewOnlyDesc', status.builtInMediaPreviewOnly === true),
		h(Row, {
			left: rowCaption(t('config.agent'), t('config.agentDesc')),
			right: h('div', { style: ROW_6 },
				h('input', { style: AGENT_INPUT, value: agentDraft, placeholder: t('config.agentPlaceholder'), 'aria-label': t('config.agent'), onChange: (e: { target?: { value?: string } }) => setAgentDraft(e?.target?.value ?? '') }),
				h(Button, { variant: 'default', size: 'sm', className: 'agy-btn', disabled: agentBusy || agentDraft.trim() === savedAgent, onClick: () => void setCfg('agent', agentDraft.trim()) }, t('config.save')),
				savedAgent !== '' ? h(Button, { variant: 'default', size: 'sm', className: 'agy-btn', disabled: agentBusy, onClick: () => void setCfg('agent', '') }, t('config.clear')) : null),
		}),
		h(AddDirsRow, { ...props }));
}
