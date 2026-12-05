import { DIRECT_AGY_SLASH_COMMANDS } from '../common/agy-slash-list.ts';
import { translateOr } from './i18n-bridge.ts';
import { h } from './react.ts';
import type { ClientContextLike } from './translate-context.ts';

const ERR_PROPS = { className: 'agy-btw-error', role: 'alert' };
const RES_PROPS = { className: 'agy-slash-result', style: { whiteSpace: 'pre-wrap', fontSize: '13px', lineHeight: 1.5 } };

export function AgySlashCommandRow(props?: { node?: { outcome?: { kind?: string; text?: string } | null } }): unknown {
  const outcome = props?.node?.outcome;
  if (outcome?.kind === 'error') {
    return h('div', ERR_PROPS, typeof outcome.text === 'string' && outcome.text !== '' ? outcome.text : translateOr('common.error', 'Command failed'));
  }
  return typeof outcome?.text === 'string' && outcome.text.trim() !== '' ? h('div', RES_PROPS, outcome.text) : null;
}

export function installAgySlashUi(ctx: ClientContextLike, localeNs: string): () => void {
  const disposers: Array<() => void> = [];
  for (const key of DIRECT_AGY_SLASH_COMMANDS) {
    try {
      const off = ctx.slots.inject('conversation.chat.commandview', () =>
        ctx.slots.register({ name: 'conversation.chat.commandview', key, locale: localeNs }, AgySlashCommandRow as never));
      if (typeof off === 'function') disposers.push(off);
    } catch { /* contained */ }
  }
  return () => { for (const off of disposers) { try { off(); } catch { /* ignore */ } } };
}
