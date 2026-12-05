import { isAgyFailureBanner, isAgyQuotaBannerLine } from '../../common/types.ts'

const RE_IMG_MD = /!\[(.*?)\]\((file:\/\/\/[^\s)]+|file:\/\/[^\s)]+|[A-Za-z]:[\\/][^\s)]+|\/home\/[^\s)]+|\/mnt\/[a-zA-Z]\/[^\s)]+|\\\\wsl\.localhost\\[^\s)]+)\)/g
const RE_EMBED_TAG = /<agent-embed\b/i
const RE_EMBED_FULL = /<agent-embed\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>(?:\s*<\/agent-embed>)?/gi
const RE_EMBED_OPEN = /^<agent-embed(?=[\s>/]|$)/i
const RE_EMBED_CLOSE = /<\/agent-embed>/i
const RE_FILE_SCHEME = /^file:\/+/i
const RE_PATH_SPLIT = /[/\\?#]/
const RE_FILE_LINK = /(^|[^!])\[([^\]]+)\]\((file:\/\/\/[^\s)]+|file:\/\/[^\s)]+)\)/g
const RE_WIN_DRIVE = /^\/[A-Za-z]:/
const RE_BSLASH = /\\/g
const RE_API_ERR = /(?:^|\r?\n)[ \t]*⚠\uFE0F?[ \t]*API error \(attempt \d+\)[^\r\n]*(?=\r?\n|$)/gi
const RE_CUTOFF = /(?:^|\r?\n)[ \t]*Your previous response was cut off because it exceeded the output token limit[^\r\n]*(?:\r?\n[ \t]*(?:Please continue|Continue directly|Resume directly|Continue from where you left off)[^\r\n]*)?(?:\r?\n[ \t]*Retries remaining:[ \t]*\d+[^\r\n]*)?(?=\r?\n|$)/gi
const RE_RETRIES = /(?:^|\r?\n)[ \t]*Retries remaining:[ \t]*\d+[ \t]*(?=\r?\n|$)/gi
const RE_LEAD_NL = /^\r?\n+/
const RE_MULTI_NL = /\n{3,}/g
const RE_WARN_LEAD = /^\s*⚠/
const RE_LINE_SPLIT = /(\r?\n)/
const RE_INFRA_FAST = /failed to |plan model not specified|proxyconnect/i

export const suffixDelta = (prev: string, next: string): string =>
  next === prev ? '' : prev === '' ? next : next.startsWith(prev) ? next.slice(prev.length) : '\n' + next

export function rewriteImageMarkdown(text: string, mediaBaseUrl?: string): string {
  if (!mediaBaseUrl || !text || text.indexOf('![') < 0) return text
  return text.replace(RE_IMG_MD, (_m, alt, target: string) => `![${alt}](${mediaBaseUrl}?path=${encodeURIComponent(target.trim())})`)
}

export function rewriteAgentEmbeds(text: string, embedBaseUrl?: string): string {
  if (!text || text.indexOf('<') < 0 || !RE_EMBED_TAG.test(text)) return text
  const base = embedBaseUrl || '/plugins/agy-link/embed'
  return text.replace(RE_EMBED_FULL, (_m, rawSrc: string) => {
    const cleanSrc = rawSrc.trim()
    if (!cleanSrc) return ''
    const label = cleanSrc.replace(RE_FILE_SCHEME, '').split(RE_PATH_SPLIT).filter(Boolean).pop() || 'widget.html'
    return `\n\n[Widget: ${label}](${base}?path=${encodeURIComponent(cleanSrc)}&agy_embed=1)\n\n`
  })
}

export function splitPendingEmbedFragment(text: string): { ready: string; pending: string } {
  const lastLt = text.lastIndexOf('<')
  if (lastLt < 0) return { ready: text, pending: '' }
  const tail = text.slice(lastLt), lower = tail.toLowerCase()
  if (lower.length < 12) return '<agent-embed'.startsWith(lower) ? { ready: text.slice(0, lastLt), pending: tail } : { ready: text, pending: '' }
  if (RE_EMBED_OPEN.test(tail)) {
    const gt = tail.indexOf('>')
    if (gt < 0) return { ready: text.slice(0, lastLt), pending: tail }
    if (tail.charCodeAt(gt - 1) === 47) return { ready: text, pending: '' }
    const afterGt = tail.slice(gt + 1)
    if (!RE_EMBED_CLOSE.test(afterGt) && '</agent-embed>'.startsWith(afterGt.trim().toLowerCase())) return { ready: text.slice(0, lastLt), pending: tail }
  }
  return { ready: text, pending: '' }
}

export function splitPendingMarkdownLink(text: string): { ready: string; pending: string } {
  const open = text.lastIndexOf('](')
  if (open < 0 || text.indexOf(')', open + 2) >= 0) return { ready: text, pending: '' }
  const labelStart = text.lastIndexOf('[', open)
  return labelStart < 0 || text.length - labelStart > 4096 ? { ready: text, pending: '' } : { ready: text.slice(0, labelStart), pending: text.slice(labelStart) }
}

export function normalizeFileLinks(text: string): string {
  if (!text || text.indexOf('file://') < 0) return text
  return text.replace(RE_FILE_LINK, (_, prefix, label, url: string) => {
    let target = url.trim()
    if (target.startsWith('file://')) { target = target.slice(7); if (RE_WIN_DRIVE.test(target)) target = target.slice(1) }
    return `${prefix}[${label}](${target.replace(RE_BSLASH, '/')})`
  })
}

export function stripAgyInternalNoise(text: string): string {
  if (!text) return text
  const hasWarn = text.indexOf('\u26a0') >= 0, hasColon = text.indexOf(':') >= 0
  if (!hasWarn && !hasColon && text.length < 70) return text
  const hasCutoff = text.length >= 70 && (text.indexOf('token limit') >= 0 || text.indexOf('TOKEN LIMIT') >= 0 || text.indexOf('Token Limit') >= 0)
  if (!hasWarn && !hasCutoff && (!hasColon || (text.indexOf('remaining:') < 0 && text.indexOf('Remaining:') < 0 && text.indexOf('REMAINING:') < 0))) return text
  let out = text
  if (hasWarn) out = out.replace(RE_API_ERR, '')
  if (hasCutoff) out = out.replace(RE_CUTOFF, '')
  if (hasColon) out = out.replace(RE_RETRIES, '')
  return out === text ? out : out.replace(RE_LEAD_NL, '').replace(RE_MULTI_NL, '\n\n')
}

export function splitPendingWarn(text: string): { ready: string; pending: string } {
  if (!text || text.charCodeAt(text.length - 1) === 10) return { ready: text, pending: '' }
  const nl = text.lastIndexOf('\n')
  if (text.indexOf('\u26a0', nl + 1) < 0) return { ready: text, pending: '' }
  const tail = nl >= 0 ? text.slice(nl + 1) : text
  return tail.length <= 320 && RE_WARN_LEAD.test(tail) ? { ready: nl >= 0 ? text.slice(0, nl + 1) : '', pending: tail } : { ready: text, pending: '' }
}

export function stripQuotaBannerLines(text: string): string {
  if (!text) return text
  const hasWarn = text.indexOf('\u26a0') >= 0
  if (!hasWarn && (text.length < 12 || !RE_INFRA_FAST.test(text))) return text
  if (isAgyFailureBanner(text)) return ''
  const parts = text.split(RE_LINE_SPLIT)
  let out = ''
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i] ?? ''
    if (!isAgyQuotaBannerLine(line) && !isAgyFailureBanner(line)) out += line + (parts[i + 1] ?? '')
  }
  return out
}

export const stripAgyBannerLines = stripQuotaBannerLines
