// DSH Goal & Plan Protocol Bridge translating agy completions into update_goal / exit_plan_mode calls.
import type { Message, StreamChunk } from '@deepseek-ai/dsh-llm'
import { toolCallIdOf } from '../provider/continuation.ts'
import { isSyntheticHarnessMessage, isToolResultMessage, textOf } from '../provider/prompt-text.ts'
import { bridgeCall, nextBridgeCallId, type ExcludeUnavailable } from './host-tools.ts'

export { resolveHostToolAccess, sdkDeclaresTool, toToolCallId, type HostToolAccess, type HostToolSupport } from './host-tools.ts'
export interface GoalContext { goalId?: string; revision?: number; round?: number; maxRounds?: number; objective?: string }
export interface LiveGoalRef { goalId: string; revision: number }
export type PlanToolContinuation = 'none' | 'dismissed' | 'continue'

const ROUND_RE = /Round:\s*(\d+)(?:\/(\d+))?/, OBJ_RE = /Objective:\s*(?:"([^"]*)"|'([^']*)'|([^\n]+))/
const GOAL_UUID_RE = /goal-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/
const GOAL_ID_RE = /\bid:\s*["']?([a-zA-Z0-9_-]+)["']?/, EXIT_PLAN_ONLY_RE = /exit_plan_mode is only available in plan mode/i
const PLAN_APPROVED_RE = /"approved"\s*:\s*true\b|plan approved\b/i
const PLAN_DISMISSED_RE = /"approved"\s*:\s*false\b|plan review(?: was)? dismissed|dismissed the plan/i
const HEADING_RE = /^#\s+\S/

function parseGoalRoundText(text: string): GoalContext | null {
  if (!text.includes('<goal_round>')) return null
  const rm = ROUND_RE.exec(text), om = OBJ_RE.exec(text), im = GOAL_UUID_RE.exec(text) ?? GOAL_ID_RE.exec(text)
  return {
    goalId: im ? (im[1] ?? im[0]) : undefined, round: rm ? parseInt(rm[1]!, 10) : undefined,
    maxRounds: rm?.[2] ? parseInt(rm[2], 10) : undefined, objective: om ? (om[1] || om[2] || om[3])?.trim() : undefined,
  }
}

const isGenuineHumanMessage = (m: Message): boolean =>
  m.role === 'user' && (m as unknown as { source?: { kind?: string } }).source?.kind !== 'goal' && !isToolResultMessage(m) && !isSyntheticHarnessMessage(m) && textOf(m).trim() !== ''

export function detectGoalContext(messages: readonly Message[]): GoalContext | null {
  let goalId: string | undefined, revision: number | undefined, round: number | undefined, maxRounds: number | undefined, objective: string | undefined, isGoal = false
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (!m) continue
    const src = (m as unknown as { source?: { kind?: string; goalId?: unknown; revision?: unknown; round?: unknown } }).source
    if (src?.kind === 'goal') {
      isGoal = true
      if (!goalId && typeof src.goalId === 'string') goalId = src.goalId
      if (revision === undefined && typeof src.revision === 'number') revision = src.revision
      if (round === undefined && typeof src.round === 'number') round = src.round
    }
    const text = textOf(m)
    if (text.includes('<goal_round>')) {
      isGoal = true
      const p = parseGoalRoundText(text)
      if (p) {
        if (!goalId && p.goalId) goalId = p.goalId
        if (revision === undefined && p.revision !== undefined) revision = p.revision
        if (round === undefined && p.round !== undefined) round = p.round
        if (maxRounds === undefined && p.maxRounds !== undefined) maxRounds = p.maxRounds
        if (!objective && p.objective) objective = p.objective
      }
    }
    if (isGenuineHumanMessage(m)) break
  }
  return isGoal ? { goalId, revision: revision ?? 1, round, maxRounds, objective } : null
}

export function resolveGoalContext(messages: readonly Message[], live: LiveGoalRef | null | undefined): GoalContext | null {
  const round = detectGoalContext(messages)
  if (live === null) return null
  return live === undefined ? round : round === null ? null : { goalId: live.goalId, revision: live.revision }
}

export function trailingNonSyntheticMessage(messages: readonly Message[]): Message | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m && !(m.role === 'user' && isSyntheticHarnessMessage(m))) return m
  }
  return undefined
}

export function isPlanMode(messages: readonly Message[], systemPrompt?: string, livePlanMode?: boolean): boolean {
  const trailing = trailingNonSyntheticMessage(messages)
  if (trailing) {
    const text = textOf(trailing)
    if (EXIT_PLAN_ONLY_RE.test(text)) return false
    if (toolCallIdOf(trailing)?.startsWith('agytc-bridge-plan-') && PLAN_APPROVED_RE.test(text)) return false
  }
  if (livePlanMode !== undefined) return livePlanMode
  if (typeof systemPrompt === 'string' && systemPrompt.includes('You are in plan mode')) return true
  const last = messages[messages.length - 1]
  return !!last && (last.role === 'user' || last.role === 'system') && textOf(last).includes('You are in plan mode')
}

export function isGoalToolContinuation(messages: readonly Message[]): boolean {
  const spanStart = Math.max(0, messages.length - 8)
  for (let i = messages.length - 1; i >= spanStart; i--) {
    const m = messages[i]
    if (!m) continue
    if (toolCallIdOf(m)?.startsWith('agytc-bridge-goal-')) return true
    const kind = (m as unknown as { source?: { kind?: string } }).source?.kind
    if (kind === 'tool-goal') return true
    if (kind === 'goal') return false
    const text = textOf(m)
    if (m.role === 'user' && (text.includes('<goal_complete>') || text.includes('<goal_blocked>'))) return true
    if (isGenuineHumanMessage(m)) return false
  }
  return false
}

export function classifyPlanToolContinuation(messages: readonly Message[]): PlanToolContinuation {
  const trailing = trailingNonSyntheticMessage(messages)
  if (!trailing || !toolCallIdOf(trailing)?.startsWith('agytc-bridge-plan-')) return 'none'
  return PLAN_DISMISSED_RE.test(textOf(trailing)) ? 'dismissed' : 'continue'
}

export const isPlanToolContinuation = (messages: readonly Message[]): boolean => classifyPlanToolContinuation(messages) !== 'none'

export function buildGoalCompleteToolCallBlock(goalContext: GoalContext, blockIdx: number, access: ExcludeUnavailable = 'direct'): StreamChunk[] {
  const goalId = goalContext.goalId || 'active-goal', revision = goalContext.revision ?? 1
  return [
    { type: 'block-start', index: blockIdx, blockType: 'tool-call' },
    { type: 'block-end', index: blockIdx, block: { type: 'tool-call', id: nextBridgeCallId(`agytc-bridge-goal-${goalId}-${revision}`), ...bridgeCall('update_goal', { goal_id: goalId, revision, action: 'complete' }, access, `complete goal ${goalId}`) } },
  ]
}

export function buildPlanExitToolCallBlock(planMarkdown: string, blockIdx: number, access: ExcludeUnavailable = 'direct'): StreamChunk[] {
  const trimmed = planMarkdown.trim()
  const plan = !trimmed ? '# Plan Completed\n\nPlan generated and ready for review.' : HEADING_RE.test(trimmed) ? trimmed : `# Implementation Plan\n\n${trimmed}`
  return [
    { type: 'block-start', index: blockIdx, blockType: 'tool-call' },
    { type: 'block-end', index: blockIdx, block: { type: 'tool-call', id: nextBridgeCallId('agytc-bridge-plan'), ...bridgeCall('exit_plan_mode', { plan }, access, 'present the plan for review') } },
  ]
}
