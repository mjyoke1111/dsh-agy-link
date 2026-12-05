export interface CompactionNotice { beforeTokens: number; afterTokens: number; items: number; summary?: string }

export function formatTokenCount(tokens: number): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return '0'
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1).replace(/\.0$/, '')}k`
  return String(Math.round(tokens))
}

export const calcTokenReduction = (before: number, after: number): string => (before <= 0 || after >= before ? '-0%' : `-${Math.round(((before - after) / before) * 100)}%`)
export const formatCompactionSummary = (before: number, after: number): string => `${formatTokenCount(before)} → ${formatTokenCount(after)} tokens (${calcTokenReduction(before, after)})`
const encodeForMarkdownUrl = (value: string): string => encodeURIComponent(value).replace(/[()'!]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())

export function renderCompactionMarker(notice: CompactionNotice): string {
  const encodedSummary = notice.summary ? encodeForMarkdownUrl(notice.summary) : ''
  return `> [✂️ **上下文已压缩** · ${formatCompactionSummary(notice.beforeTokens, notice.afterTokens)}](#agy-compaction-card?before=${notice.beforeTokens}&after=${notice.afterTokens}&items=${notice.items}&summary=${encodedSummary})\n\n`
}
