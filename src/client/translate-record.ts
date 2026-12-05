import { TRANSLATION_KIND, TRANSLATION_EVENT_TYPE } from './translate-context.ts';

function stateOf(ev: { seq?: number; data?: unknown }): Record<string, unknown> {
	const data = (ev.data ?? {}) as Record<string, unknown>;
	const str = (v: unknown) => (typeof v === 'string' ? v : '');
	const num = (v: unknown, fb = 0) => (typeof v === 'number' ? v : fb);
	const seq = num(ev.seq);
	return {
		seq,
		turn: num(data.sourceTurn, num(data.turn)),
		anchorSeq: num(data.anchorSeq, seq),
		text: str(data.text),
		original: str(data.original),
		model: str(data.model),
		effort: str(data.effort),
		accountId: str(data.accountId),
		createdAt: num(data.createdAt),
	};
}

export function translationDefinition(): Record<string, unknown> {
	return {
		kind: TRANSLATION_KIND,
		target: 'chat',
		match: (event: { type?: string; seq?: number; data?: unknown } | null) => {
			if (event === null || event.type !== TRANSLATION_EVENT_TYPE) return null;
			const messageId = (event.data as { messageId?: unknown } | undefined)?.messageId;
			return { id: typeof messageId === 'string' && messageId !== '' ? 'msg:' + messageId : String(event.seq ?? 0), role: 'start' };
		},
		start: (_context: unknown, match: { event?: { seq?: number; data?: unknown } }) => stateOf(match.event ?? {}),
		update: (context: { state?: unknown }, match: { event?: { seq?: number; data?: unknown } }) => {
			const next = stateOf(match.event ?? {});
			return (next.text as string).trim() === '' ? context.state : next;
		},
		buildViewNode: (context: { key: string; id: string; state?: Record<string, unknown>; start?: { location?: unknown } }) => {
			const state = context.state;
			if (state === undefined || typeof state.text !== 'string' || state.text.trim() === '') return null;
			const anchorSeq = typeof state.anchorSeq === 'number' ? state.anchorSeq : 0;
			return {
				key: context.key, kind: TRANSLATION_KIND, id: context.id, target: 'chat',
				anchorSeq: anchorSeq + 0.1, location: { kind: 'session' }, groupTree: 'turn', visibility: 'visible', data: state,
			};
		},
	};
}
