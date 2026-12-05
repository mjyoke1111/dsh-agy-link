import { EnvHttpProxyAgent, ProxyAgent, fetch as undiciFetch } from 'undici'
import { detectSystemProxy } from './wincred.ts'

const MAX_CACHED_AGENTS = 32
export const AGY_FETCH_TIMEOUT_MS = 10_000
let defaultEnvAgent: EnvHttpProxyAgent | null = null
const perProxyAgents = new Map<string, ProxyAgent>()
const perScopeEnvAgents = new Map<string, EnvHttpProxyAgent>()

function lruAgent<T extends { close(): Promise<void> }>(map: Map<string, T>, key: string, create: () => T): T {
  const hit = map.get(key)
  if (hit) { map.delete(key); map.set(key, hit); return hit }
  if (map.size >= MAX_CACHED_AGENTS) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) { const old = map.get(oldest); map.delete(oldest); void old?.close().catch(() => undefined) }
  }
  const next = create()
  map.set(key, next)
  return next
}

export function dispatcherKeyFor(proxyUrl?: string, accountScope?: string): string {
  const scope = accountScope?.trim() || 'global', effective = (proxyUrl ?? '').trim() || (detectSystemProxy() ?? '').trim() || 'env'
  return `${scope}@@${effective}`
}

export function agentForScope(proxyUrl?: string, accountScope?: string): EnvHttpProxyAgent | ProxyAgent {
  const effective = (proxyUrl ?? '').trim() || (detectSystemProxy() ?? '').trim()
  if (effective) {
    const parsed = new URL(effective)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return lruAgent(perProxyAgents, dispatcherKeyFor(effective, accountScope), () => new ProxyAgent(effective))
    }
  }
  if (accountScope?.trim()) return lruAgent(perScopeEnvAgents, accountScope.trim(), () => new EnvHttpProxyAgent())
  return (defaultEnvAgent ??= new EnvHttpProxyAgent())
}

export async function closeProxyAgents(): Promise<void> {
  const agents: Array<{ close(): Promise<void> }> = [...perProxyAgents.values(), ...perScopeEnvAgents.values(), ...(defaultEnvAgent ? [defaultEnvAgent] : [])]
  defaultEnvAgent = null; perProxyAgents.clear(); perScopeEnvAgents.clear()
  await Promise.allSettled(agents.map((a) => a.close()))
}

export function agyFetch(url: string, init: RequestInit = {}, proxyUrl?: string, accountScope?: string): Promise<Response> {
  const callerSignal = (init as { signal?: AbortSignal | null }).signal ?? undefined
  const signal = callerSignal ? AbortSignal.any([AbortSignal.timeout(AGY_FETCH_TIMEOUT_MS), callerSignal]) : AbortSignal.timeout(AGY_FETCH_TIMEOUT_MS)
  return undiciFetch(url, { ...(init as object), signal, dispatcher: agentForScope(proxyUrl, accountScope) }) as unknown as Promise<Response>
}
