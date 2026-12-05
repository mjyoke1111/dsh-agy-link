import { normalizeCommandLocale, type ResolvedCommandLocale } from '../common/command-locales.ts';
import { ALL_CLIENT_LOCALES, NS } from './locales.ts';

export type Translate = (key: string, params?: Record<string, unknown>) => string;
export type ClientLocaleOverride = ResolvedCommandLocale | null;

const PLACEHOLDER_RE = /\{(\w+)\}/g;

export function fillTemplate(template: string, params?: Record<string, unknown>): string {
  return template.includes('{')
    ? template.replace(PLACEHOLDER_RE, (_, name: string) => String(params?.[name] ?? ''))
    : template;
}

let active: Translate | null = null;
let localeOverride: ClientLocaleOverride = null;
const overrideListeners = new Set<() => void>();

export function getClientLocaleOverride(): ClientLocaleOverride { return localeOverride; }

export function setClientLocaleOverride(raw: string | null | undefined): void {
  const norm = normalizeCommandLocale(raw);
  const next: ClientLocaleOverride = norm && norm !== 'auto' ? norm : null;
  if (next === localeOverride) return;
  localeOverride = next;
  for (const fn of overrideListeners) { try { fn(); } catch { /* ignore */ } }
}

export function subscribeLocaleOverride(listener: () => void): () => void {
  overrideListeners.add(listener);
  return () => { overrideListeners.delete(listener); };
}

export function translateWithOverride(key: string, params?: Record<string, unknown>): string | null {
  if (localeOverride === null) return null;
  const template = (ALL_CLIENT_LOCALES[localeOverride] as Record<string, string> | undefined)?.[key];
  return typeof template === 'string' && template !== '' ? fillTemplate(template, params) : null;
}

export function bindTranslator(ctx: unknown): void {
  try {
    const bound = (ctx as { locale?: { bind?: (ns: string) => Translate } } | undefined)?.locale?.bind?.(NS);
    active = typeof bound === 'function' ? bound : null;
  } catch { active = null; }
}

export function translateOr(key: string, fallback: string, params?: Record<string, unknown>): string {
  const overridden = translateWithOverride(key, params);
  if (overridden !== null) return overridden;
  if (active !== null) {
    try {
      const value = active(key, params);
      if (typeof value === 'string' && value !== '' && value !== key) return value;
    } catch { /* fall through */ }
  }
  return fillTemplate(fallback, params);
}

export function resetTranslatorForTest(): void {
  active = null;
  localeOverride = null;
}
