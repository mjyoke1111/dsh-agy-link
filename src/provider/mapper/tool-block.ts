import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import type { RawUsage } from '../../common/types.ts'
import { mirrorCallId } from '../../host/recording.ts'
import { buildMirrorRunCode, MIRROR_TOOL_NAME, WRAPPER_TOOL_NAME, toolStepBrief, unwrapMcpTool } from '../../host/mirror-tool.ts'
import { rememberToolCallId, toToolCallId, type ToolCallState } from './tool-calls.ts'
import { usageFromRaw } from './usage.ts'

export interface ToolCallBlockInput {
  runId: string
  absIndex: number
  toolName: string
  args: unknown
  resolvedFullArgs?: Record<string, unknown>
  useCodeWrapper: boolean
  blockIdx: number
  toolCallStates: Map<string, ToolCallState>
  finalUsage: () => RawUsage | null | undefined
  zeroDeltaUsage?: () => RawUsage | null | undefined
}

export interface ToolCallBlockResult { chunks: StreamChunk[]; nextBlockIdx: number }

export function buildToolCallBlock(input: ToolCallBlockInput): ToolCallBlockResult {
  const { blockIdx: idx, useCodeWrapper: useCode, resolvedFullArgs: fullArgs } = input
  const toolName = useCode ? WRAPPER_TOOL_NAME : MIRROR_TOOL_NAME
  const streamObj = typeof input.args === 'object' && input.args !== null ? (input.args as Record<string, unknown>) : undefined
  const merged = fullArgs !== undefined ? { ...fullArgs, ...(streamObj ?? {}) } : input.args
  if (fullArgs !== undefined && merged !== null && typeof merged === 'object' && Array.isArray(fullArgs.steps) && fullArgs.steps.length > 0) {
    const m = merged as Record<string, unknown>
    if (!Array.isArray(m.steps) || m.steps.length === 0) {
      m.steps = fullArgs.steps
      if (typeof fullArgs.markdown === 'string' && typeof m.markdown !== 'string') m.markdown = fullArgs.markdown
    }
  }
  const { tool, server, input: unwrappedInput } = unwrapMcpTool(input.toolName, merged)
  const argumentsJson = useCode
    ? JSON.stringify(buildMirrorRunCode(input.runId, input.absIndex, tool, toolStepBrief(tool, unwrappedInput, server)))
    : JSON.stringify({ run: input.runId, step: input.absIndex, tool, ...(server !== undefined ? { server } : {}), ...(unwrappedInput !== undefined ? { input: unwrappedInput } : {}) })
  const assignedCallId = rememberToolCallId(input.toolCallStates, mirrorCallId(input.runId, input.absIndex), toolName)
  const trackedCut = input.finalUsage() ?? input.zeroDeltaUsage?.()
  const chunks: StreamChunk[] = [
    { type: 'block-start', index: idx, blockType: 'tool-call' },
    { type: 'block-end', index: idx, block: { type: 'tool-call', id: toToolCallId(assignedCallId), name: toolName, arguments: argumentsJson } },
  ]
  if (trackedCut && Object.keys(trackedCut).length > 0) chunks.push({ type: 'usage', usage: usageFromRaw(trackedCut) })
  chunks.push({ type: 'finish', reason: { kind: 'tool-calls' } })
  return { chunks, nextBlockIdx: idx + 1 }
}
