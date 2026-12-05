import { h, registerConversationDefinitions, win, type ClientContextLike } from './translate-context.ts';
import { translateOr } from './i18n-bridge.ts';

export const ACP_REPORT_KIND = 'agy-acp-report';
export const ACP_REPORT_EVENT_TYPE = 'plugin:agy-link/acp-report';
export const ACP_NOTICE_KIND = 'agy-acp-notice';
export const ACP_NOTICE_EVENT_TYPE = 'plugin:agy-link/acp-notice';

const CARD_STYLE_ID = 'dsh-agy-link-acp-css-v1';
const CARD_PROPS = { className: 'agy-acp-card' };
const HEAD_PROPS = { className: 'agy-acp-head' };
const BADGE_PROPS = { className: 'agy-acp-badge' };
const HINT_PROPS = { className: 'agy-acp-hint' };
const BODY_PROPS = { className: 'agy-acp-body' };

type ChatNodeContext = { key: string; id: string; state?: Record<string, unknown>; start?: { location?: unknown } };

function makeAcpDef(kind: string, eventType: string, withKind: boolean): Record<string, unknown> {
	return {
		kind,
		target: 'chat',
		match: (event: { type?: string; seq?: number } | null) =>
			event !== null && event.type === eventType ? { id: String(event.seq ?? 0), role: 'start' } : null,
		start: (_context: unknown, match: { event?: { seq?: number; data?: unknown } }) => {
			const ev = match.event ?? {};
			const data = (ev.data ?? {}) as Record<string, unknown>;
			const base: Record<string, unknown> = {
				seq: typeof ev.seq === 'number' ? ev.seq : 0,
				text: typeof data.text === 'string' ? data.text : '',
				at: typeof data.at === 'number' ? data.at : 0,
			};
			if (withKind) base.kind = typeof data.kind === 'string' ? data.kind : '';
			return base;
		},
		update: (context: { state?: unknown }) => context.state,
		buildViewNode: (context: ChatNodeContext) => {
			const state = context.state;
			if (state === undefined || typeof state.text !== 'string' || state.text.trim() === '') return null;
			return {
				key: context.key, kind, id: context.id, target: 'chat',
				anchorSeq: typeof state.seq === 'number' ? state.seq : 0,
				location: context.start?.location ?? { kind: 'unresolved' },
				visibility: 'visible', data: state,
			};
		},
	};
}

export function acpReportDefinition(): Record<string, unknown> { return makeAcpDef(ACP_REPORT_KIND, ACP_REPORT_EVENT_TYPE, false); }
export function acpNoticeDefinition(): Record<string, unknown> { return makeAcpDef(ACP_NOTICE_KIND, ACP_NOTICE_EVENT_TYPE, true); }

function shell(badge: string, text: string, hint: string): unknown {
	return h('div', CARD_PROPS,
		h('div', HEAD_PROPS, h('span', BADGE_PROPS, badge), h('span', HINT_PROPS, hint)),
		h('div', BODY_PROPS, ...text.split('\n').map((line, i) =>
			line === '' ? h('div', { key: String(i), className: 'agy-acp-gap' }) : h('div', { key: String(i) }, line))),
	);
}

export function AcpReportCard(props?: { node?: { data?: Record<string, unknown> } }): unknown {
	const data = props?.node?.data ?? {};
	const text = typeof data.text === 'string' ? data.text.trim() : '';
	if (text === '') return null;
	return shell(
		translateOr('acp.reportBadge', 'agy background report'),
		text,
		translateOr('acp.reportHint', 'Pushed by agy · no extra turn spent'),
	);
}

export function AcpNoticeCard(props?: { node?: { data?: Record<string, unknown> } }): unknown {
	const data = props?.node?.data ?? {};
	const text = typeof data.text === 'string' ? data.text.trim() : '';
	if (text === '') return null;
	const drain = data.kind === 'acp-drain-aborted';
	return shell(
		drain ? translateOr('acp.drainBadge', 'agy background task stopped') : translateOr('acp.resetBadge', 'agy session rebuilt'),
		drain ? translateOr('acp.drainText', text) : translateOr('acp.resetText', text),
		translateOr('acp.noticeHint', 'agy channel notice'),
	);
}

const ACP_CSS = `
.agy-acp-card { margin: 8px 0; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.24)); border-radius: var(--dsw-alias-radius-md, 8px); background: transparent; font-size: 13px; line-height: 1.6; }
.agy-acp-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.agy-acp-badge { font-size: 11px; font-weight: 600; letter-spacing: 0.02em; color: var(--dsw-alias-label-secondary, #666); text-transform: none; }
.agy-acp-hint { font-size: 11px; color: var(--dsw-alias-label-tertiary, #888); }
.agy-acp-body { white-space: pre-wrap; word-break: break-word; color: var(--dsw-alias-label-primary, inherit); }
.agy-acp-gap { height: 6px; }
`;

function injectStyles(): void {
	try {
		const doc = win.document;
		if (!doc || doc.getElementById(CARD_STYLE_ID) !== null) return;
		const el = doc.createElement('style');
		el.id = CARD_STYLE_ID;
		el.textContent = ACP_CSS;
		;(doc.head ?? doc.documentElement)?.appendChild(el);
	} catch { /* SSR/tests */ }
}

export function installAcpCards(ctx: ClientContextLike, localeNs: string): () => void {
	injectStyles();
	const teardowns: Array<() => void> = [registerConversationDefinitions(ctx, 'acp', () => [acpReportDefinition(), acpNoticeDefinition()])];
	try {
		for (const [key, comp] of [[ACP_REPORT_KIND, AcpReportCard], [ACP_NOTICE_KIND, AcpNoticeCard]] as const) {
			teardowns.push(ctx.slots.inject('conversation.chat.node', () =>
				ctx.slots.register({ name: 'conversation.chat.node', key, locale: localeNs }, comp as never)) ?? (() => {}));
		}
	} catch { /* host without chat slots */ }
	return () => {
		for (const off of teardowns) { try { off(); } catch { /* ignore */ } }
		try { (win.document?.getElementById(CARD_STYLE_ID) as { remove?: () => void } | null)?.remove?.(); } catch { /* ignore */ }
	};
}
