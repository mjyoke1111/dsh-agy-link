// One translator, registered once, shared by every client module.
import { normalizeCommandLocale, type ResolvedCommandLocale } from '../common/command-locales.ts';
import { ALL_CLIENT_LOCALES, NS } from './locales.ts';

export type Translate = (key: string, params?: Record<string, unknown>) => string;
export type ClientLocaleOverride = ResolvedCommandLocale | null;

/** Fill `{name}` placeholders in a template. */
export function fillTemplate(template: string, params?: Record<string, unknown>): string {
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? ''));
}

let active: Translate | null = null;
let localeOverride: ClientLocaleOverride = null;
const overrideListeners = new Set<() => void>();

function normalizeOverride(raw: string | null | undefined): ClientLocaleOverride {
  const norm = normalizeCommandLocale(raw);
  return norm && norm !== 'auto' ? norm : null;
}

export function getClientLocaleOverride(): ClientLocaleOverride {
  return localeOverride;
}

export function setClientLocaleOverride(raw: string | null | undefined): void {
  const next = normalizeOverride(raw);
  if (next === localeOverride) return;
  localeOverride = next;
  for (const fn of overrideListeners) {
    try { fn(); } catch { /* ignore listener errors */ }
  }
}

export function subscribeLocaleOverride(listener: () => void): () => void {
  overrideListeners.add(listener);
  return () => { overrideListeners.delete(listener); };
}

export function translateWithOverride(key: string, params?: Record<string, unknown>): string | null {
  if (localeOverride === null) return null;
  const dict = ALL_CLIENT_LOCALES[localeOverride] as Record<string, string> | undefined;
  const template = dict?.[key];
  return typeof template === 'string' && template !== '' ? fillTemplate(template, params) : null;
}

/**
 * Bind the plugin's locale service. Safe to call more than once (a plugin
 * reload replaces the binding), and tolerant of a host without `locale`.
 */
export function bindTranslator(ctx: unknown): void {
  try {
    const locale = (ctx as { locale?: { bind?: (ns: string) => Translate } } | undefined)?.locale;
    const bound = locale?.bind?.(NS);
    active = typeof bound === 'function' ? bound : null;
  } catch {
    active = null;
  }
}

/**
 * Translate a key, honoring any explicit plugin language override first, then
 * the bound host locale, then `fallback` (English).
 */
export function translateOr(key: string, fallback: string, params?: Record<string, unknown>): string {
  const overridden = translateWithOverride(key, params);
  if (overridden !== null) return overridden;
  if (active !== null) {
    try {
      const value = active(key, params);
      if (typeof value === 'string' && value !== '' && value !== key) return value;
    } catch {
      // fall through to the default copy
    }
  }
  return fillTemplate(fallback, params);
}

/** Test/reset seam: drop the binding and override. */
export function resetTranslatorForTest(): void {
  active = null;
  localeOverride = null;
}
