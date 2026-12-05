import { STYLE_ID, win, TRANSLATION_KIND, registerConversationDefinitions, type ClientContextLike } from './translate-context.ts';
import { injectStyles, TranslationCard } from './translate-card.ts';
import { TranslateAction, TIP_ID } from './translate-state.ts';
import { translationDefinition } from './translate-record.ts';

export { TRANSLATION_KIND, TRANSLATION_EVENT_TYPE, currentSessionId } from './translate-context.ts';
export { renderMarkdown } from './translate-card.ts';
export { actionStateOf, setActionState, subscribeActionState } from './translate-state.ts';
export { translationDefinition };

export function installTranslationUi(ctx: ClientContextLike, localeNs: string): () => void {
	injectStyles();
	const disposers: Array<() => void> = [registerConversationDefinitions(ctx, 'translation', () => [translationDefinition()])];
	try {
		ctx.slots.inject('conversation.chat.node', () =>
			ctx.slots.register({ name: 'conversation.chat.node', key: TRANSLATION_KIND, locale: localeNs }, TranslationCard as never));
		ctx.slots.inject('conversation.chat.assistant-actions', () =>
			ctx.slots.register(
				{ name: 'conversation.chat.assistant-actions', id: 'agy-tsl-message', order: 20, locale: localeNs, inject: (sessionId: string) => ({ sessionId }) },
				((props?: Record<string, unknown>) => TranslateAction({ ...(props ?? {}), ctx })) as never,
			));
	} catch (e) { console.warn('[dsh-agy-link] translation slots unavailable:', e); }
	return () => {
		for (const dispose of disposers) { try { dispose(); } catch { /* ignore */ } }
		try {
			const doc = win.document as unknown as { getElementById?: (id: string) => { remove?: () => void } | null } | null | undefined;
			doc?.getElementById?.(TIP_ID)?.remove?.();
			doc?.getElementById?.(STYLE_ID)?.remove?.();
		} catch { /* ignore */ }
	};
}
