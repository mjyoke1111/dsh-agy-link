export interface LeadingAgySlash { commandLine: string; rest: string }

const LEADING_SLASH_RE = /^(\/[a-z][a-z0-9_-]*)(?:[ \t]+([^\r\n]*))?(?:\r?\n([\s\S]*))?$/i

export function extractLeadingAgySlash(prompt: string): LeadingAgySlash | null {
  const trimmed = prompt.trimStart()
  if (trimmed.charCodeAt(0) !== 47) return null
  const m = LEADING_SLASH_RE.exec(trimmed)
  if (!m) return null
  const inlineArgs = (m[2] ?? '').trim()
  return { commandLine: inlineArgs ? `${m[1]} ${inlineArgs}` : m[1]!, rest: (m[3] ?? '').trim() }
}

export function formatWithLeadingAgySlash(slash: LeadingAgySlash, contextBody: string): string {
  return [slash.commandLine, slash.rest, contextBody.trim()].filter(Boolean).join('\n\n')
}
