import type { OrchestrationTodoState } from './live.ts'

export interface AcpPlanEntry { text: string; state: OrchestrationTodoState }

const asObj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

function todoState(raw: unknown): OrchestrationTodoState {
  const s = str(raw).trim().toLowerCase()
  if (s === 'completed' || s === 'done' || s === 'complete') return 'done'
  return s === 'in_progress' || s === 'in-progress' || s === 'active' || s === 'running' ? 'in_progress' : 'pending'
}

export function readPlanUpdate(update: Record<string, unknown>): AcpPlanEntry[] | null {
  if (update.sessionUpdate !== 'plan') return null
  const raw = update.entries ?? update.plan
  if (!Array.isArray(raw)) return null
  const out: AcpPlanEntry[] = []
  for (const item of raw) {
    const o = asObj(item), text = (str(o?.content) || str(o?.text) || str(o?.title)).trim()
    if (text) out.push({ text, state: todoState(o?.status) })
  }
  return out.length ? out : null
}

export const readModeUpdate = (u: Record<string, unknown>): string | null =>
  u.sessionUpdate === 'current_mode_update' ? ((str(u.currentModeId) || str(u.modeId) || str(u.current_mode_id)).trim() || null) : null

export const readSessionInfoTitle = (u: Record<string, unknown>): string | null =>
  u.sessionUpdate === 'session_info_update' ? ((str(u.title) || str(asObj(u.info)?.title)).trim() || null) : null

export function readUsageWindow(u: Record<string, unknown>): { used?: number; size?: number } | null {
  if (u.sessionUpdate !== 'usage_update') return null
  const used = typeof u.used === 'number' && Number.isFinite(u.used) ? u.used : undefined
  const size = typeof u.size === 'number' && Number.isFinite(u.size) ? u.size : undefined
  return used === undefined && size === undefined ? null : { ...(used !== undefined ? { used } : {}), ...(size !== undefined ? { size } : {}) }
}

export function readToolPlan(u: Record<string, unknown>, toolName: string): string | null {
  if (toolName !== 'exit_plan_mode' && toolName !== 'exit_plan') return null
  const input = asObj(u.rawInput) ?? asObj(u.args)
  return input ? (str(input.plan ?? input.Plan ?? input.text ?? input.markdown).trim() || null) : null
}
