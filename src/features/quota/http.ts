import { looksLikeTosViolation, looksLikeValidationRequired } from '../../common/types.ts'
import { agyUserAgent } from '../../domain/quota/identity.ts'
import type { DiscoveredModelsResponse, QuotaSummaryResponse, UserQuotaResponse } from '../../domain/quota/parse.ts'
import { agyFetch } from '../../host/net.ts'
import { AGY_ENDPOINTS, fetchUserInfo as fetchOAuthUserInfo, OAUTH_USERINFO_URL } from '../../host/oauth.ts'
import { endpointHealthKey, orderEndpointsByHealth, type EndpointHealthLike, type QuotaEndpointOp } from './endpoint-health.ts'

export { OAUTH_USERINFO_URL }

export interface QuotaSummaryFailure {
  kind: 'no_license' | 'no_summary_access' | 'validation_required' | 'tos_violation' | 'auth' | 'http' | 'network'
  status?: number
  detail?: string
  actionUrl?: string
}

export interface QuotaHttpDeps {
  agyVersion(): string | null
  accountScope?: string
  getPreferredEndpointIndex(): number
  setPreferredEndpointIndex(index: number): void
  fetchSummaryEndpoint(endpoint: string, accessToken: string, proxyUrl?: string, accountScope?: string): Promise<Response>
  fetchUserQuotaEndpoint(endpoint: string, accessToken: string, proxyUrl?: string, accountScope?: string): Promise<Response>
  endpointHealth?: EndpointHealthLike
  onSummaryFailure?: (failure: QuotaSummaryFailure | null) => void
}

function orderedEndpoints(preferredIndex: number, op: QuotaEndpointOp, health?: EndpointHealthLike): string[] {
  const n = AGY_ENDPOINTS.length
  const rot = Array.from({ length: n }, (_, i) => AGY_ENDPOINTS[(preferredIndex + i) % n]!)
  return orderEndpointsByHealth(rot, op, health)
}

function apiErrorStatus(bodyText: string): string | undefined {
  try {
    const s = (JSON.parse(bodyText) as { error?: { status?: unknown } }).error?.status
    return typeof s === 'string' ? s : undefined
  } catch { return undefined }
}

function networkFailureCode(error: unknown): string | undefined {
  const code = (error as { cause?: { code?: unknown } })?.cause?.code
  return typeof code === 'string' ? code : undefined
}

function extractHttpsActionUrl(bodyText: string): string | undefined {
  try {
    const details = (JSON.parse(bodyText) as { error?: { details?: Array<Record<string, unknown>> } })?.error?.details
    if (Array.isArray(details)) {
      for (const d of details) {
        const meta = d?.metadata as Record<string, unknown> | undefined
        const direct = meta?.validation_url ?? meta?.appeal_url ?? d?.url
        if (typeof direct === 'string' && direct.startsWith('https://')) return direct
        if (Array.isArray(d?.links)) {
          for (const l of d.links) {
            const u = (l as Record<string, unknown> | undefined)?.url
            if (typeof u === 'string' && u.startsWith('https://')) return u
          }
        }
      }
    }
  } catch {}
  return bodyText.match(/https:\/\/(?:accounts|support)\.google\.com\/[^\s"'<>]+/)?.[0]
}

export function classifySummaryRefusal(status: number, bodyText = ''): QuotaSummaryFailure {
  const detail = apiErrorStatus(bodyText)
  const base = { status, ...(detail !== undefined ? { detail } : {}) }
  if (status === 401) return { kind: 'auth', ...base }
  if (status === 403) {
    if (looksLikeTosViolation(bodyText)) {
      const actionUrl = extractHttpsActionUrl(bodyText)
      return { kind: 'tos_violation', ...base, ...(actionUrl ? { actionUrl } : {}) }
    }
    if (looksLikeValidationRequired(bodyText)) {
      const actionUrl = extractHttpsActionUrl(bodyText)
      return { kind: 'validation_required', ...base, ...(actionUrl ? { actionUrl } : {}) }
    }
    if (detail === 'PERMISSION_DENIED') return { kind: 'no_summary_access', status, detail }
    if (/licen[cs]e/i.test(bodyText)) return { kind: 'no_license', ...base }
  }
  return { kind: 'http', ...base }
}

export function fetchUserInfo(accessToken: string, proxyUrl?: string, accountScope?: string): Promise<{ email?: string; name?: string } | null> {
  return fetchOAuthUserInfo(accessToken, proxyUrl, accountScope)
}

function postQuotaRpc(endpoint: string, rpc: string, accessToken: string, proxyUrl: string | undefined, agyVersion: string | null, accountScope?: string): Promise<Response> {
  return agyFetch(`${endpoint}/v1internal:${rpc}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', 'User-Agent': agyUserAgent(agyVersion) },
    body: '{}',
  }, proxyUrl, accountScope)
}

export const requestQuotaSummaryEndpoint = (endpoint: string, accessToken: string, proxyUrl: string | undefined, agyVersion: string | null, accountScope?: string): Promise<Response> =>
  postQuotaRpc(endpoint, 'retrieveUserQuotaSummary', accessToken, proxyUrl, agyVersion, accountScope)

export const requestUserQuotaEndpoint = (endpoint: string, accessToken: string, proxyUrl: string | undefined, agyVersion: string | null, accountScope?: string): Promise<Response> =>
  postQuotaRpc(endpoint, 'retrieveUserQuota', accessToken, proxyUrl, agyVersion, accountScope)

export async function fetchQuotaSummary(deps: QuotaHttpDeps, accessToken: string, proxyUrl?: string): Promise<QuotaSummaryResponse | null> {
  const endpoints = orderedEndpoints(deps.getPreferredEndpointIndex(), 'summary', deps.endpointHealth)
  let partial: QuotaSummaryResponse | null = null
  let refusal: QuotaSummaryFailure | null = null
  for (let i = 0; i < endpoints.length; i++) {
    const ep = endpoints[i]!, hk = endpointHealthKey('summary', ep)
    try {
      const res = await deps.fetchSummaryEndpoint(ep, accessToken, proxyUrl, deps.accountScope)
      if (res.ok) {
        deps.endpointHealth?.noteSuccess(hk)
        const summary = (await res.json()) as QuotaSummaryResponse
        const hasGemini = summary?.groups?.some((g) => (g.displayName || '').toLowerCase().includes('gemini') || (g.description || '').toLowerCase().includes('gemini'))
        if (hasGemini) {
          if (partial && Array.isArray(partial.groups)) {
            const seen = new Set(partial.groups.map((g) => (g.displayName || '').toLowerCase()))
            for (const g of summary.groups || []) {
              const name = (g.displayName || '').toLowerCase()
              if (!seen.has(name)) { partial.groups.push(g); seen.add(name) }
            }
            deps.onSummaryFailure?.(null)
            return partial
          }
          if (i > 0 && !partial) deps.setPreferredEndpointIndex(AGY_ENDPOINTS.indexOf(ep))
          deps.onSummaryFailure?.(null)
          return summary
        }
        if (!partial && summary?.groups?.length) partial = summary
      }
      if (res.status === 401 || res.status === 403) {
        deps.endpointHealth?.noteSuccess(hk)
        refusal = classifySummaryRefusal(res.status, await res.text().catch(() => ''))
        break
      }
      if (res.status >= 500) deps.endpointHealth?.noteFailure(hk)
      else deps.endpointHealth?.noteSuccess(hk)
      refusal = classifySummaryRefusal(res.status)
    } catch (error) {
      deps.endpointHealth?.noteFailure(hk)
      const detail = networkFailureCode(error)
      refusal = { kind: 'network', ...(detail !== undefined ? { detail } : {}) }
    }
  }
  deps.onSummaryFailure?.(partial === null ? refusal : null)
  return partial
}

async function fetchSimpleQuotaRpc<T>(deps: QuotaHttpDeps, op: 'userQuota' | 'models', call: (ep: string) => Promise<Response>): Promise<T | null> {
  for (const ep of orderedEndpoints(deps.getPreferredEndpointIndex(), op, deps.endpointHealth)) {
    const hk = endpointHealthKey(op, ep)
    try {
      const res = await call(ep)
      if (res.ok) { deps.endpointHealth?.noteSuccess(hk); return (await res.json()) as T }
      if (res.status === 401 || res.status === 403) { deps.endpointHealth?.noteSuccess(hk); break }
      if (res.status >= 500) deps.endpointHealth?.noteFailure(hk)
      else deps.endpointHealth?.noteSuccess(hk)
    } catch { deps.endpointHealth?.noteFailure(hk) }
  }
  return null
}

export const fetchUserQuota = (deps: QuotaHttpDeps, accessToken: string, proxyUrl?: string): Promise<UserQuotaResponse | null> =>
  fetchSimpleQuotaRpc<UserQuotaResponse>(deps, 'userQuota', (ep) => deps.fetchUserQuotaEndpoint(ep, accessToken, proxyUrl, deps.accountScope))

export const fetchAvailableModels = (deps: QuotaHttpDeps, accessToken: string, proxyUrl?: string): Promise<DiscoveredModelsResponse | null> =>
  fetchSimpleQuotaRpc<DiscoveredModelsResponse>(deps, 'models', (ep) => postQuotaRpc(ep, 'fetchAvailableModels', accessToken, proxyUrl, deps.agyVersion(), deps.accountScope))
