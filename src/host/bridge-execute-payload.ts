// Cross-version payload builder for bridged DSH tools.execute calls (0.2.1 / 0.2.2 / 0.2.3).
import type { BridgeStep, StepToolSet } from './bridge-steps.ts'

export interface BridgeExecutePayload {
  calls: Array<{ type: 'tool-call'; id: string; name: string; arguments: string }>
  callId?: string
  name?: string
  arguments?: unknown
  toolSet?: StepToolSet
  toolStep?: unknown
  agent?: unknown
  parent?: symbol
  signal: AbortSignal
}

export interface BridgeExecuteInput {
  callId: string; name: string; args: unknown; signal: AbortSignal
  step: BridgeStep | undefined; agent: unknown; isPtc: boolean; allows: (name: string) => boolean
}

export function bridgeExecutePayload({ callId, name, args, signal, step, agent, isPtc, allows }: BridgeExecuteInput): BridgeExecutePayload {
  const normArgs = args ?? {}
  return {
    calls: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(normArgs) }],
    signal,
    ...(step && { toolSet: { view: (scope?: unknown) => new Map([...step.toolSet.view(scope)].filter(([n]) => allows(n))) } }),
    ...(step?.toolStep ? { toolStep: step.toolStep } : {}),
    ...(agent === undefined ? {} : { agent }),
    callId, name, arguments: normArgs,
    ...(isPtc ? { parent: Symbol(callId) } : {}),
  }
}
