import type { Translator } from '../hooks/useTranslation.ts';
import type { StatusPayload } from '../status.ts';
import { boolRow, segRow } from './helpers.ts';

type VisArgs = { t: Translator; status: StatusPayload; loadingAction: string | null; setCfg: (key: string, value: unknown) => Promise<void> };

export function renderTranslateVisibilityRows(args: VisArgs): unknown[] {
	return [
		boolRow(args, 'showTranslateAction', 'config.showTranslateAction', 'config.showTranslateActionDesc', args.status.showTranslateAction !== false, 'vis-showTranslateAction'),
		segRow(args, 'translateDisplay', 'config.translateDisplay', 'config.translateDisplayDesc',
			args.status.translateDisplay === 'replace' ? 'replace' : 'card',
			[
				{ value: 'card', label: args.t('config.translateDisplayCard') },
				{ value: 'replace', label: args.t('config.translateDisplayReplace') },
			],
			{ rowKey: 'vis-translateDisplay' }),
	];
}

export function renderHeaderBadgeRow(args: VisArgs): unknown {
	return boolRow(args, 'showHeaderBadge', 'config.showHeaderBadge', 'config.showHeaderBadgeDesc', args.status.showHeaderBadge !== false, 'vis-showHeaderBadge');
}

export function renderOrchestrationVisibilityRows(args: VisArgs): unknown[] {
	return [
		boolRow(args, 'showOrchestration', 'config.showOrchestration', 'config.showOrchestrationDesc', args.status.showOrchestration !== false, 'vis-showOrchestration'),
		boolRow(args, 'nativeSubagents', 'config.nativeSubagents', 'config.nativeSubagentsDesc', args.status.nativeSubagents !== false, 'vis-nativeSubagents'),
	];
}

export function renderVisibilityRows(args: VisArgs): unknown[] {
	return [renderHeaderBadgeRow(args), ...renderTranslateVisibilityRows(args)];
}
