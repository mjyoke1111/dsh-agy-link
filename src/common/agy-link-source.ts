import type { ContextFormed, MessageSource } from '@deepseek-ai/dsh-llm/message'

declare module '@deepseek-ai/dsh-llm/message' {
  interface MessageSourceMap { 'plugin:agy-link': { readonly kind: 'plugin:agy-link' } & ContextFormed }
}

export const AGY_LINK_NOTICE_KIND = 'plugin:agy-link'
export type AgyLinkNoticeSource = Extract<MessageSource, { kind: 'plugin:agy-link'; form: 'notice' }>
export const agyLinkNoticeSource = (summary: string): AgyLinkNoticeSource => ({ kind: AGY_LINK_NOTICE_KIND, form: 'notice', summary })
export const isAgyLinkNoticeSource = (source: { kind?: unknown; form?: unknown } | undefined): boolean => source?.kind === AGY_LINK_NOTICE_KIND && source?.form === 'notice'
