import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-locale/client';
import { CLIENT_LOCALE_LIST, NS } from './locales.ts';
import { installAgyToolView } from './toolview.ts';
import { installMermaidRendering } from './mermaid.ts';
import { installAutoExpandReasoning } from './reasoning.ts';
import { installImageEnhancer, setClientContext } from './images.ts';
import { installSidebarMediaPreviews } from './images/sidebar-preview.ts';
import { setServicesContext } from './services.ts';
import { installOrchestrationTab } from './orchestration/tab.ts';
import { installAgentEmbedRenderer } from './embed.ts';
import { installDecisionChips } from './decisions.ts';
import { installTranslationUi } from './translate.ts';
import { installAcpCards } from './acp-notice.ts';
import { installBtwUi } from './btw.ts';
import { installAgySlashUi } from './slash-commands.ts';
import { installCompactionCard } from './compaction.ts';
import { ensureScrollListener, disposeScrollListener, setOverlaySuspended } from './scroll-guard.ts';
import { installSettingsNavIcon } from './icons.ts';
import { disposeStatusPolling, ensureStatusPolling, setOpenConsoleIntentHandler } from './status.ts';
import { h } from './react.ts';
import { injectGlobalStyles } from './styles.ts';
import { agyModalStore } from './ui/Modal.ts';
import { createSettingsSection } from './sections/SettingsSection.ts';
import { createSessionStatus } from './sections/SessionStatus.ts';
import type { LocaleLike } from './hooks/useTranslation.ts';
import { bindTranslator } from './i18n-bridge.ts';

export const name = 'dsh-agy-link-client';
export const inject = ['slots', 'locale'];

export interface ClientContext extends Context {
	slots: {
		inject(name: string, register: () => () => void): void;
		register(
			opts: { name: string; key?: string; id?: string; order?: number; priority?: number; label?: string | (() => string); locale?: string },
			Component: (props?: unknown) => unknown,
		): () => void;
	};
}

function tryInstall(label: string, fn: () => (() => void) | void): () => void {
	try { return fn() ?? (() => {}); }
	catch (err) { console.warn(`[dsh-agy-link] ${label}:`, err); return () => {}; }
}

function openAgySettingsSection(attempt = 0): void {
	if (typeof document === 'undefined' || attempt > 40) return;
	if (document.querySelector('.agy-console')) return;
	const modal = document.querySelector('[data-shortcut-modal="settings"]');
	if (modal) {
		const nav = Array.from(modal.querySelectorAll('nav button')).find((b) => (b.textContent ?? '').trim() === 'Antigravity');
		if (nav) { (nav as HTMLElement).click(); return; }
		setTimeout(() => openAgySettingsSection(attempt + 1), 150);
		return;
	}
	const trigger = Array.from(document.querySelectorAll('button[aria-haspopup="dialog"]')).find((b) =>
		/settings|设置|設定/i.test(b.getAttribute('aria-label') ?? ''));
	if (trigger) {
		(trigger as HTMLElement).click();
	} else {
		const opener = document.querySelector('[data-sidebar-opener]');
		if (opener) (opener as HTMLElement).click();
	}
	setTimeout(() => openAgySettingsSection(attempt + 1), 150);
}

export function apply(ctx: ClientContext): void {
	setClientContext(ctx);
	setServicesContext(ctx);
	injectGlobalStyles();
	setOpenConsoleIntentHandler(() => openAgySettingsSection());
	ctx.effect(() => { ensureStatusPolling(); return () => { setOpenConsoleIntentHandler(null); disposeStatusPolling(); }; }, 'agy-link: status polling');

	const locale = ctx.locale;
	bindTranslator(ctx);
	ctx.effect(() => {
		const safeAddLanguage = (lang: { id: string; label: string; fallback: string }) => {
			try {
				const snap = typeof locale?.getSnapshot === 'function' ? locale.getSnapshot()?.locales : undefined;
				const list = Array.isArray(snap) ? snap : typeof (locale as any)?.localeList === 'function' ? (locale as any).localeList() : [];
				if (Array.isArray(list) && list.some((l: { id?: string }) => l?.id?.toLowerCase() === lang.id.toLowerCase())) return () => {};
				return locale.addLanguage(lang);
			} catch (err: unknown) {
				if (/already registered/i.test(String((err as any)?.message || err))) return () => {};
				throw err;
			}
		};
		const safeRegister = (ns: string, lang: string, dict: Record<string, string>) => {
			try { return locale.register(ns, lang as any, dict as any); }
			catch (err: unknown) {
				if (/already has locale/i.test(String((err as any)?.message || err))) return () => {};
				throw err;
			}
		};
		const disposers: Array<() => void> = [];
		for (const e of CLIENT_LOCALE_LIST) if (e.addToHost) disposers.push(safeAddLanguage({ id: e.id, label: e.label, fallback: 'en' }));
		for (const e of CLIENT_LOCALE_LIST) disposers.push(safeRegister(NS, e.id, e.dict));
		return () => { for (let i = disposers.length - 1; i >= 0; i--) disposers[i]!(); };
	}, 'agy-link: locale dictionaries');

	const AgySettingsSection = createSettingsSection(locale as unknown as LocaleLike);
	const AgySessionStatus = createSessionStatus(locale as unknown as LocaleLike, AgySettingsSection as never);
	const sectionLabel = () => locale.bind(NS)('section.label');
	const injectSlot = (slotName: string, opts: Record<string, unknown>, comp: (props?: unknown) => unknown) =>
		ctx.slots.inject(slotName, () => ctx.slots.register({ name: slotName, locale: NS, ...opts } as never, comp));
	const renderConfigPanel = (ownerProps?: unknown) =>
		(ownerProps as { view?: string } | undefined)?.view === 'summary' ? null : h(AgySettingsSection, { isModal: false });

	injectSlot('conversation.session.header.actions', { id: 'agy-link-status', order: 10, label: sectionLabel, inject: (sessionId: string) => ({ sessionId }) }, AgySessionStatus);
	injectSlot('settings.section', { id: 'agy-link', order: 20, label: sectionLabel }, AgySettingsSection as (props?: unknown) => unknown);
	injectSlot('plugins.bundle.config', { key: 'dsh-agy-link' }, renderConfigPanel);
	injectSlot('plugins.row.config', { key: 'dsh-agy-link#agy-link' }, renderConfigPanel);

	ctx.effect(() => {
		ensureScrollListener();
		return () => {
			disposeScrollListener();
			agyModalStore.open = false;
			setOverlaySuspended(false);
			if (typeof document !== 'undefined' && document.documentElement) document.documentElement.classList.remove('agy-modal-open');
		};
	});

	tryInstall('agy tool view registration failed', () => { installAgyToolView(ctx); });
	tryInstall('orchestration tab registration failed', () => { installOrchestrationTab(ctx); });

	ctx.effect(() => installAutoExpandReasoning());
	ctx.effect(() => installMermaidRendering());
	ctx.effect(() => installImageEnhancer(ctx));
	ctx.effect(() => installAgentEmbedRenderer());
	ctx.effect(() => installDecisionChips());
	ctx.effect(() => installCompactionCard());

	// Keep translation, ACP, btw, and slash inside ONE effect so chat-node slots never double.
	ctx.effect(() => {
		try {
			const dispose = installTranslationUi(ctx as never, NS);
			const disposeAcp = tryInstall('ACP cards unavailable', () => installAcpCards(ctx as never, NS));
			const disposeBtw = tryInstall('btw UI unavailable', () => installBtwUi(ctx as never, NS));
			const disposeSlash = tryInstall('slash UI unavailable', () => installAgySlashUi(ctx as never, NS));
			return () => { disposeSlash(); disposeBtw(); disposeAcp(); dispose(); };
		} catch (e) {
			console.warn('[dsh-agy-link] translation UI unavailable:', e);
			return () => {};
		}
	});

	ctx.effect(() => installSidebarMediaPreviews(ctx as never), 'agy-link: sidebar media previews');
	ctx.effect(() => installSettingsNavIcon(ctx, sectionLabel));
}
