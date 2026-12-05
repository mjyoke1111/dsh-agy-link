import { normalizeFileLinks, rewriteAgentEmbeds, rewriteImageMarkdown, stripAgyInternalNoise } from './text.ts'

const RE_MEDIA_TAIL = /\/media\/?$/

export function formatAssistantText(text: string, mediaBaseUrl: string | undefined, embedBaseUrl?: string): string {
  if (!text) return text
  const clean = stripAgyInternalNoise(text)
  const embedBase = embedBaseUrl ?? (mediaBaseUrl ? mediaBaseUrl.replace(RE_MEDIA_TAIL, '/embed') : undefined)
  const withEmbeds = rewriteAgentEmbeds(clean, embedBase)
  const withImages = mediaBaseUrl ? rewriteImageMarkdown(withEmbeds, mediaBaseUrl) : withEmbeds
  return normalizeFileLinks(withImages)
}
