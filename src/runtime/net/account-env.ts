import { homedir } from 'node:os'
import type { PluginConfig } from '../../common/types.ts'
import { ensureLoopbackNoProxy, foldProxyEnvCase, isolatedHomeEnv, proxyEnvFor } from '../agy/env.ts'
import { detectSystemProxy } from './system-proxy.ts'

export interface AccountEnvRef { id?: string; dir?: string; proxyUrl?: string }
export interface BuildAgyEnvInput {
  account?: AccountEnvRef; cfg: PluginConfig; base?: NodeJS.ProcessEnv; sessionId?: string; telemetryFlags?: boolean
}
export interface BuildAgyEnvWithProxyInput {
  account?: AccountEnvRef; proxy?: string; base?: NodeJS.ProcessEnv; sessionId?: string; cloudCodeUrl?: string
}

const TELEMETRY_KEYS = ['DO_NOT_TRACK', 'DISABLE_TELEMETRY', 'GOOGLE_CLOUD_DISABLE_TELEMETRY', 'ANTIGRAVITY_DISABLE_TELEMETRY'] as const

export function pickProxy(accountProxy: string | undefined, globalProxy: string | undefined): string | undefined {
  return (accountProxy ?? '').trim() || (globalProxy ?? '').trim() || detectSystemProxy() || undefined
}

export const resolveProxy = (account: AccountEnvRef | undefined, cfg: PluginConfig): string | undefined =>
  pickProxy(account?.proxyUrl, cfg.proxyUrl)

export const accountHome = (account: AccountEnvRef | undefined): string =>
  account?.dir ? account.dir : (process.env.HOME ?? homedir())

export function buildAgyEnvWithProxy(input: BuildAgyEnvWithProxyInput): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...(input.base ?? process.env) }
  if (input.sessionId) env.DSH_MCP_SESSION = input.sessionId
  if (input.account?.dir) Object.assign(env, isolatedHomeEnv(input.account.dir))
  const cloudCode = input.cloudCodeUrl?.trim()
  if (cloudCode) env.CLOUD_CODE_URL = cloudCode
  const proxy = input.proxy?.trim()
  if (proxy) { Object.assign(env, proxyEnvFor(proxy)); ensureLoopbackNoProxy(env) }
  return foldProxyEnvCase(env)
}

export function buildAgyEnv(input: BuildAgyEnvInput): NodeJS.ProcessEnv {
  const env = buildAgyEnvWithProxy({
    ...(input.account ? { account: input.account } : {}),
    proxy: resolveProxy(input.account, input.cfg),
    cloudCodeUrl: input.cfg.cloudCodeUrl,
    ...(input.base ? { base: input.base } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
  })
  const disable = input.telemetryFlags === true && input.cfg.disableTelemetry
  for (const k of TELEMETRY_KEYS) { if (disable) env[k] = '1'; else delete env[k] }
  return env
}
