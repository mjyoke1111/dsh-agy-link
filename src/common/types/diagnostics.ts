export function looksLikeAuthFailure(text: string): boolean {
  if (!text) return false
  const nonMcpLines = text.split(/\r?\n/).filter((line) => !/\bmcp\b.*(?:authentication (?:required|failed)|not signed in|please sign in)/i.test(line)).join('\n')
  return /authentication required|authentication failed|please sign in|not signed in|timed out waiting for authentication/i.test(nonMcpLines)
}

export const looksLikeTosViolation = (text?: string): boolean => Boolean(text && /\bTOS_VIOLATION\b|violation of Terms of Service|This service has been disabled in this account/i.test(text))
export const looksLikeValidationRequired = (text?: string): boolean => Boolean(text && /\bVALIDATION_REQUIRED\b|Verify your account to continue/i.test(text))
export const looksLikeHeadlessPermissionDenial = (text?: string): boolean => Boolean(text && /(?:approval|confirmation|review)\s+required\s+in\s+(?:non-interactive|print|headless)|cannot\s+(?:prompt|request)\s+(?:for\s+)?(?:permission|approval|review)\s+in\s+(?:print|non-interactive)|tool\s+execution\s+denied:\s*approval\s+required|headless mode cannot prompt for|a tool required [^\n]*permission that headless mode cannot prompt for|no output produced [—-]+ a tool required/i.test(text))
export const HEADLESS_PERMISSION_ERROR_HINT = 'Antigravity refused an interactive permission prompt in headless print mode. Set permissionMode to "skip" (or run `/agy mode skip`) so unattended tool runs can proceed.'
export const looksLikeEligibilityFailure = (text: string): boolean => /eligibility check failed|not eligible for antigravity|not currently available in your (?:location|country|region)|not available in your (?:location|country|region)|user location is not supported|location is not supported for the api|not supported in your (?:location|country|region)/i.test(text)
export const ELIGIBILITY_ERROR_HINT = 'Google Antigravity is not eligible for this account/region. Use an account and network location where Antigravity is available (see https://antigravity.google).'
export const extractAuthUrl = (text: string): string | undefined => text.match(/https:\/\/accounts\.google\.com\/\S+/)?.[0].replace(/[)\]>.,;\x27\x22]+$/, '')
export const looksLikeAiCreditsLow = (text?: string): boolean => Boolean(text && /ai credits balance is too low|insufficient ai credits|out of ai credits|ai credits? (?:exhausted|depleted)/i.test(text))
export const looksLikeModelScopedCapacity = (text?: string): boolean => Boolean(text && /\b(?:on|for) this model\b|this model(?:'s)?\s+(?:quota|capacity|limit)|model[-\s]specific\s+(?:quota|capacity|limit)/i.test(text))
export const isModelScopedQuotaTool = (toolName: string): boolean => toolName === 'generate_image'
export const isImageModelId = (model?: string): boolean => Boolean(model && /image/i.test(model))
export const isModelScopedQuotaFailure = (text?: string): boolean => Boolean(text && (looksLikeModelScopedCapacity(text) || isImageModelId(extractQuotaErrorModel(text))))

export function looksLikeHardRateLimit(text?: string): boolean {
  if (!text) return false
  return looksLikeAiCreditsLow(text) || /RESOURCE_EXHAUSTED|\bQUOTA_EXHAUSTED\b|"?code"?\s*[:=]\s*429\b|"?status"?\s*[:=]\s*429\b|HTTP(?:\/[\d.]+)?[ :]?429\b|too many requests|individual quota reached|quota (?:exceeded|reached|exhausted|limit)|rate[ -]?limit(?:ed)? (?:exceeded|reached|hit)?|exceeded (?:your |the )?quota|has been exhausted|exhausted your (?:quota|capacity)|out of quota|check quota|insufficient quota|usage limit reached/i.test(text)
}

export const isAccountScopedFailure = (code: string | undefined): boolean =>
  code === 'RATE_LIMIT' || code === 'ELIGIBILITY' || code === 'NETWORK' || code === 'OVERLOADED' || code === 'AUTH'

export const looksLikeCapacityExhaustion = (text?: string): boolean => Boolean(text && /model (?:is )?overloaded|experiencing high traffic|is overloaded|capacity (?:exhausted|unavailable)|temporarily (?:overloaded|unavailable)|server (?:is )?busy|overloaded and unable to|503\s+Service\s+Unavailable|UNAVAILABLE\s*\(code 503\)|service is currently unavailable|529\s+Overloaded/i.test(text))
export const looksLikeRateLimit = (text?: string): boolean => Boolean(text && (looksLikeHardRateLimit(text) || looksLikeCapacityExhaustion(text)))

export function parseResetDurationMs(text?: string): number | undefined {
  if (!text) return undefined
  const compact = text.match(/(?:resets?\s+(?:in|after)|"(?:quotaResetDelay|retryDelay)"\s*:\s*")\s*((?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\s*(?:(\d+(?:\.\d+)?)\s*s)?)/i)
  if (compact && (compact[2] || compact[3] || compact[4])) {
    const totalMs = Math.round((parseInt(compact[2] || '0', 10) * 3600 + parseInt(compact[3] || '0', 10) * 60 + parseFloat(compact[4] || '0')) * 1000)
    if (Number.isFinite(totalMs) && totalMs > 0) return totalMs
  }
  const word = text.match(/(?:resets?|retry)\s+(?:in|after)\s+(\d+)\s*(hour|hr|minute|min|second|sec)s?/i)
  if (word) {
    const num = parseInt(word[1]!, 10), u = word[2]!.toLowerCase()
    return num * (u.startsWith('h') ? 3_600_000 : u.startsWith('m') ? 60_000 : 1_000)
  }
  const iso = text.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/)
  if (iso) { const parsed = Date.parse(iso[0]); if (!Number.isNaN(parsed) && parsed > Date.now()) return parsed - Date.now() }
  return undefined
}

const TRANSIENT_BURST_CAP_MS = 30_000

export function isTransientBurstRateLimit(text?: string): boolean {
  if (!text || !/\bRATE_LIMIT_EXCEEDED\b/i.test(text) || /\bQUOTA_EXHAUSTED\b|individual quota reached/i.test(text)) return false
  const resetMs = parseResetDurationMs(text)
  return resetMs !== undefined && resetMs > 0 && resetMs <= TRANSIENT_BURST_CAP_MS
}

export const extractQuotaErrorModel = (text?: string): string | undefined => text?.match(/"model"\s*:\s*"([A-Za-z0-9._:/-]+)"/i)?.[1]

export function isAgyQuotaBannerLine(line: string): boolean {
  const trimmed = line.trim()
  if (!/^⚠\uFE0F?\s+/.test(trimmed)) return false
  const body = trimmed.replace(/^⚠\uFE0F?\s+/, '')
  return looksLikeHardRateLimit(body) && !isTransientBurstRateLimit(body)
}

export function extractAgyQuotaBanner(text?: string): string | undefined {
  if (!text) return undefined
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const last = lines[lines.length - 1]
  return last && isAgyQuotaBannerLine(last) ? last : undefined
}

export function isHardQuotaResultError(ok: boolean, error?: string, response?: string): boolean {
  if (ok) return Boolean(extractAgyQuotaBanner(response))
  const target = error && error.trim() !== '' ? error : response
  return Boolean(target && looksLikeHardRateLimit(target) && !isTransientBurstRateLimit(target))
}

const AGY_INFRA_BANNER = /(failed to construct (?:the )?executor|plan model not specified|failed to fetch user info|proxyconnect)/i
const AGY_TRANSIENT_INFRA_BANNER = /(failed to fetch user info|proxyconnect)/i
const AGY_TRANSIENT_BANNER = /^⚠\uFE0F?\s*(?:(?:UNAUTHENTICATED\s*\(code 401\)|INTERNAL\s*\(code 500\)|UNAVAILABLE\s*\(code 503\)|DEADLINE_EXCEEDED\s*\(code 504\)|NOT_FOUND\s*\(code 404\))|There was a network issue connecting to the server|Our servers are experiencing high traffic|Model produced invalid output)/i
const AGY_POLICY_BANNER = /^⚠\uFE0F?\s*(?:You do not have a valid license of this product)/i
const AGY_BANNER_CONTINUATION_RE = /(?:try again|unavailable|timeout|timed out|proxyconnect|invalid|error|credentials|administrator|license|code \d+|#\d+)/i

export function isAgyFailureBanner(text: string): boolean {
  const body = text.trim()
  if (!body) return false
  const lines = body.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lines.length === 0 || lines.length > 2) return false
  if (lines.length === 2 && /[.!?。]$/.test(lines[0]!.trim()) && !AGY_BANNER_CONTINUATION_RE.test(lines[1]!)) return false
  return AGY_INFRA_BANNER.test(body) || AGY_TRANSIENT_BANNER.test(body) || AGY_POLICY_BANNER.test(body)
}

export function isTransientUpstreamBanner(text?: string): boolean {
  const banner = extractAgyFailureBanner(text)
  return banner !== undefined && (AGY_TRANSIENT_BANNER.test(banner) || AGY_TRANSIENT_INFRA_BANNER.test(banner))
}

export function extractAgyFailureBanner(text?: string): string | undefined {
  if (!text) return undefined
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lines.length === 0) return undefined
  if (lines.length <= 2) { const joined = lines.join('\n'); if (isAgyFailureBanner(joined)) return joined }
  const last = lines[lines.length - 1]!
  if (/^⚠\uFE0F?\s+/.test(last) && isAgyFailureBanner(last)) return last
  if (lines.length >= 2) {
    const prev = lines[lines.length - 2]!
    if (/^⚠\uFE0F?\s+/.test(prev) && isAgyFailureBanner(`${prev}\n${last}`)) return `${prev}\n${last}`
  }
  return undefined
}

export function failureBannerAfter(previous: string | null, chunk: string): string | null {
  const text = chunk.trim()
  if (isAgyFailureBanner(text)) return text
  if (previous !== null && isAgyFailureBanner(`${previous}\n${text}`)) return `${previous}\n${text}`
  return null
}

export class TrailingBannerTracker {
  private banner: string | null = null
  private fragmentAcc = ''
  note(ev: { kind: string; stepKind?: string; text?: string; fragment?: boolean }): boolean {
    if (ev.kind === 'step' && ev.stepKind === 'text') {
      const chunk = ev.text ?? ''
      if (ev.fragment === true) {
        this.fragmentAcc += chunk
        const extracted = extractAgyFailureBanner(this.fragmentAcc)
        if (extracted !== undefined) { this.banner = extracted; return true }
        const next = failureBannerAfter(this.banner, chunk)
        if (next !== null) { this.banner = next; return true }
        this.banner = null; return false
      }
      this.fragmentAcc = ''
      const next = failureBannerAfter(this.banner, chunk)
      if (next !== null) { this.banner = next; return true }
    }
    if (ev.kind !== 'init') { this.banner = null; this.fragmentAcc = '' }
    return false
  }
  get current(): string | null { return this.banner }
  reset(): void { this.banner = null; this.fragmentAcc = '' }
}

export function isNonConsumableResultError(ok: boolean, error?: string, response?: string): boolean {
  if (isHardQuotaResultError(ok, error, response) || extractAgyFailureBanner(response) !== undefined) return true
  if (ok) return false
  return Boolean((error && isAgyFailureBanner(error)) || looksLikeTosViolation(error) || looksLikeTosViolation(response) || looksLikeValidationRequired(error) || looksLikeValidationRequired(response) || (error && (looksLikeEligibilityFailure(error) || looksLikeAuthFailure(error))))
}
