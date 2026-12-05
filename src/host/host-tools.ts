// Bridge helpers determining how DSH host tools are reachable (direct vs PTC run_code).
import * as dshLlm from '@deepseek-ai/dsh-llm'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'

const llmApi = dshLlm as { ToolCallId?: (id: string) => ToolCallId; CallId?: (id: string) => ToolCallId }
export const toToolCallId: (id: string) => ToolCallId = llmApi.ToolCallId ?? llmApi.CallId ?? ((id: string) => id as unknown as ToolCallId)

export type HostToolAccess = 'direct' | 'run_code' | 'unavailable'
export type ExcludeUnavailable = 'direct' | 'run_code'
export type HostToolSupport = boolean | ExcludeUnavailable
export interface BridgeToolSupport { goalUpdate: HostToolSupport; planExit: HostToolSupport; askUser: HostToolSupport }
export interface BridgeToolOptions { planActive: boolean; aux?: boolean }

export const NO_BRIDGE_TOOLS: BridgeToolSupport = { goalUpdate: false, planExit: false, askUser: false }

const ESCAPE_RE = /[.*+?^${}()|[\]\\]/g
const sdkToolReCache = new Map<string, RegExp>()
let bridgeCallSeq = 0

function toolDeclRe(toolName: string): RegExp {
  let re = sdkToolReCache.get(toolName)
  if (!re) {
    const escaped = toolName.replace(ESCAPE_RE, '\\$&')
    re = new RegExp(`^\\s*(?:${escaped}|"${escaped}")\\s*:`, 'm')
    if (sdkToolReCache.size < 128) sdkToolReCache.set(toolName, re)
  }
  return re
}

function toolArgsMapBody(system: string | undefined): string | null {
  if (!system) return null
  const open = system.indexOf('interface ToolArgsMap {')
  if (open < 0) return null
  const end = system.indexOf('\n}', open)
  return end < 0 ? system.slice(open) : system.slice(open, end)
}

export function sdkDeclaresTool(system: string | undefined, toolName: string): boolean {
  if (!toolName) return false
  const body = toolArgsMapBody(system)
  return body !== null && toolDeclRe(toolName).test(body)
}

export function resolveHostToolAccess(toolName: string, tools: readonly { name: string }[] | undefined, system: string | undefined): HostToolAccess {
  const names = new Set((tools ?? []).map((t) => t.name))
  if (names.has(toolName)) return 'direct'
  return names.has('run_code') && !names.has('agy_tool') && sdkDeclaresTool(system, toolName) ? 'run_code' : 'unavailable'
}

export function resolveBridgeToolSupport(tools: readonly { name: string }[] | undefined, system: string | undefined, opts: BridgeToolOptions): BridgeToolSupport {
  const names = new Set((tools ?? []).map((t) => t.name))
  const ptcBody = names.has('run_code') && !names.has('agy_tool') ? toolArgsMapBody(system) : null
  const access = (name: string): HostToolSupport =>
    names.has(name) ? 'direct' : (ptcBody !== null && toolDeclRe(name).test(ptcBody) ? 'run_code' : false)
  return {
    goalUpdate: access('update_goal'),
    planExit: opts.planActive ? access('exit_plan_mode') : false,
    askUser: opts.aux === true ? false : access('ask_user_question'),
  }
}

export function nextBridgeCallId(prefix: string): ToolCallId {
  return toToolCallId(`${prefix}-${Date.now().toString(36)}-${(++bridgeCallSeq).toString(36)}`)
}

export function bridgeCall(toolName: string, args: Record<string, unknown>, access: ExcludeUnavailable, purpose: string): { name: string; arguments: string } {
  const json = JSON.stringify(args)
  if (access === 'direct') return { name: toolName, arguments: json }
  return {
    name: 'run_code',
    arguments: JSON.stringify({
      code: `// dsh-agy-link bridge: ${purpose} through the tools SDK (only run_code is callable directly)\nconsole.log(JSON.stringify(await tools['${toolName}'](${json})))`,
      description: `${purpose} · ${toolName}`,
    }),
  }
}
