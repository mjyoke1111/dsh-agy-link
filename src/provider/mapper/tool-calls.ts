import * as dshLlm from '@deepseek-ai/dsh-llm'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'

type IdMod = { ToolCallId?: (id: string) => ToolCallId; CallId?: (id: string) => ToolCallId }
export const toToolCallId: (id: string) => ToolCallId =
  (dshLlm as IdMod).ToolCallId ?? (dshLlm as IdMod).CallId ?? ((id: string) => id as unknown as ToolCallId)

export interface ToolCallBinding { readonly id: string; readonly name: string }
export interface ToolCallState { last: ToolCallBinding; pending: ToolCallBinding[] }

export function rememberToolCallId(toolNames: Map<string, ToolCallState>, rawCallId: string, name: string): string {
  const state = toolNames.get(rawCallId)
  const assigned = state === undefined ? rawCallId : state.last.name === name ? state.last.id : `${rawCallId}#${name}`
  const binding = { id: assigned, name }
  toolNames.set(rawCallId, { last: binding, pending: [...(state?.pending ?? []), binding] })
  return assigned
}

export function consumeToolBinding(toolNames: Map<string, ToolCallState>, callId: string): ToolCallBinding | undefined {
  const state = toolNames.get(callId)
  return state ? (state.pending.shift() ?? state.last) : undefined
}

export function expirePendingToolCalls(toolNames: Map<string, ToolCallState>): void {
  for (const state of toolNames.values()) if (state.pending.length > 0) state.pending = []
}
