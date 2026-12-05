export type SeatRole = 'planner' | 'executor' | 'unknown'
export interface OrchestrationSeat {
  role: SeatRole; model: string; short: string; calls: number
  contextTokens?: number; cacheReadTokens?: number; inputTokens: number; outputTokens: number; lastAt: number
}
export interface OrchestrationStep {
  seq: number; tool: string; brief: string; seat: SeatRole; model?: string
  state: 'ACTIVE' | 'DONE' | 'ERROR' | 'CANCELED'; startedAt: number; endedAt?: number
}
export interface OrchestrationTodo { text: string; state: 'pending' | 'in_progress' | 'done' }
export interface OrchestrationContext { used?: number; size?: number; seat?: SeatRole; at: number }
export interface SubagentItem {
  conversationId: string; role: string; typeName: string; state?: string
  running: boolean; lastAction: string; startedAt: number; lastAt: number
}
export interface BackgroundTaskItem { taskId: string; lines: string[]; skipped: number; updatedAt: number }
export interface OrchestrationSnapshot {
  session: string; conversationId: string; live: boolean; seats: OrchestrationSeat[]; steps: OrchestrationStep[]
  todos: OrchestrationTodo[]; plan?: { text: string; at: number }; mode?: string; title?: string
  context: OrchestrationContext; subagents: SubagentItem[]; background: BackgroundTaskItem[]; updatedAt: number
}
export interface OrchestrationResponse { ok?: boolean; disabled?: boolean; orchestration: OrchestrationSnapshot | null }
export interface ToolSeatEntry { seat: SeatRole; model?: string; short?: string; tool: string; at: number }
export interface ToolSeatsResponse { ok?: boolean; disabled?: boolean; seats: Record<string, ToolSeatEntry> }
