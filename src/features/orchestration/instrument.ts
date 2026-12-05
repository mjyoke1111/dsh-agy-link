import { parseChecklistSteps } from '../../common/checklist.ts'
import type { AgyEvent, RawUsage } from '../../common/types/events.ts'
import { backgroundLogOf } from '../subagent/task-activity.ts'
import { readModeUpdate, readPlanUpdate, readSessionInfoTitle, readToolPlan, readUsageWindow } from './acp-updates.ts'
import { attachOrchestration, type OrchestrationLedger } from './live.ts'

type AcpUpdate = Record<string, unknown>

export interface TurnInstrumentation {
  readonly ledger: OrchestrationLedger | null
  resume(): void
  onEvent(ev: AgyEvent): void
  noteUpdate(update: AcpUpdate): void
  noteStep(ev: AgyEvent, update: AcpUpdate): void
  noteTranscriptSample(sample: { model?: string; usage: RawUsage }): void
  settle(): void
}

export interface InstrumentTurnOptions {
  isAux: boolean; sessionKey: string; conversationId: string; activeModel: string
  append: (ev: AgyEvent) => void; learnWindow: (model: string, size: number | undefined) => void
}

export function instrumentTurn(opts: InstrumentTurnOptions): TurnInstrumentation {
  const ledger = !opts.isAux && opts.sessionKey ? attachOrchestration(opts.sessionKey, opts.conversationId) : null
  return {
    ledger,
    resume() { ledger?.resume() },
    onEvent(ev) {
      const taskLog = backgroundLogOf(ev as Parameters<typeof backgroundLogOf>[0])
      if (taskLog !== null) { ledger?.noteBackground(taskLog.taskId, taskLog.lines, taskLog.skipped); return }
      opts.append(ev)
    },
    noteUpdate(update) {
      const win = readUsageWindow(update)
      if (win) { opts.learnWindow(opts.activeModel, win.size); ledger?.noteContext(win.used, win.size) }
      const plan = readPlanUpdate(update); if (plan) ledger?.notePlanEntries(plan)
      const mode = readModeUpdate(update); if (mode) ledger?.noteMode(mode)
      const title = readSessionInfoTitle(update); if (title) ledger?.noteTitle(title)
    },
    noteStep(ev, update) {
      if (!ledger || ev.kind !== 'step' || ev.stepKind !== 'tool' || !ev.tool) return
      const tool = ev.tool
      if (ledger.currentModel) ev.model = ledger.currentModel
      ledger.noteTool({ callId: ev.stepKey, tool: tool.name, args: tool.args, state: ev.state })
      const planText = readToolPlan(update, tool.name)
      if (planText) ledger.notePlan(planText)
      if (tool.name === 'update_steps' || tool.name === 'todo_write' || tool.name === 'write_todos') {
        ledger.noteStepsTodos(parseChecklistSteps((tool.args ?? {}) as Record<string, unknown>, typeof tool.output === 'string' ? tool.output : ''))
      }
    },
    noteTranscriptSample(sample) { ledger?.noteTranscriptSample(sample.model ?? '', sample.usage) },
    settle() { ledger?.settle() },
  }
}

export function beginOrchestrationTurn(isAux: boolean, sessionKey: string, conversationId: string): void {
  if (!isAux && sessionKey) attachOrchestration(sessionKey, conversationId).beginTurn()
}
