import { defineTool } from '@deepseek-ai/dsh-tools'
import { checklistToDshTodos, formatChecklistMarkdown, parseChecklistSteps } from '../../common/checklist.ts'
import type { RunRegistry } from '../../host/run-registry.ts'
import { noteToolSeatFromRecording } from '../../features/orchestration/tool-seats.ts'
import { toolInput, unwrapMcpTool } from './args.ts'
import { toolStepBrief } from './brief.ts'
import { MIRROR_TOOL_NAME } from './names.ts'
import { presentMirrorCall, presentMirrorResult } from './present.ts'
import { recoverStepOutput } from './result-recovery.ts'

const RE_META_MCP = /^(call_mcp_tool|callMcpTool|call_mcp|mcp_call)$/i
const RE_OK = /^OK$/i

export function recordingUnavailable(step: number, toolName: string, input?: unknown, reason?: string): string {
  const label = toolName ? toolStepBrief(toolName, input) : ''
  const why = reason || 'the step ran for a long time and the in-memory recording was recycled'
  return `⚠ [agy bridge] This agy tool step executed, but its recorded output is no longer resident in the bridge (${why}). Nothing is wrong with the tool or the workspace, and there is nothing to debug here — do NOT investigate the bridge, its logs or this message; continue the user's task. If the output is needed, re-run the same operation as a new step. Step #${step}${label ? ': ' + label : ''}`
}

export function defineAgyMirrorTool(deps: { runs: RunRegistry }) {
  const enrichArgs = (args: Record<string, unknown>): Record<string, unknown> => {
    let tool = typeof args.tool === 'string' ? args.tool : ''
    let input = args.input
    const server = typeof args.server === 'string' ? args.server : undefined
    if (tool === '' || RE_META_MCP.test(tool)) {
      const t = deps.runs.get(typeof args.run === 'string' ? args.run : '')?.toolEventAt(typeof args.step === 'number' ? args.step : -1) ?? null
      if (t !== null) { if (tool === '') tool = t.name; input ??= t.args }
    }
    const u = unwrapMcpTool(tool, input)
    return { ...args, tool: u.tool, input: u.input, ...(u.server ? { server: u.server } : server ? { server } : {}) }
  }
  return defineTool({
    name: MIRROR_TOOL_NAME,
    description: 'Internal to the dsh-agy-link bridge: replays one tool activity recorded from a Google Antigravity (agy) CLI run so it renders as a native tool card and rides the agent loop. Emitted automatically by the antigravity provider — do not call it directly.',
    parameters: {
      run: { type: 'string', required: true, description: 'Recording run id.' },
      step: { type: 'number', required: true, description: 'Recorded event index of the tool step.' },
      tool: { type: 'string', description: 'agy tool name that ran (optional — resolved from the recording).' },
      input: { type: 'json', description: 'agy tool arguments as recorded (optional — resolved from the recording).' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    presentCall: (args) => presentMirrorCall(enrichArgs(args as Record<string, unknown>)),
    presentResult: (args, result) => presentMirrorResult(enrichArgs(args as Record<string, unknown>), result),
    async execute(args, exec) {
      void exec.signal
      const runId = typeof args.run === 'string' ? args.run : ''
      const step = typeof args.step === 'number' ? args.step : -1
      const toolName = typeof args.tool === 'string' ? args.tool : ''
      const input = toolInput(args as { input?: unknown })
      const rec = deps.runs.get(runId)
      if (!rec) return recordingUnavailable(step, toolName, input)
      const t = rec.toolEventAt(step)
      if (t === null) {
        const ev = step >= 0 && step < rec.length ? rec.eventAt(step) : undefined
        const reason = ev === undefined
          ? 'the step index is outside this recording — the step has not been recorded (yet), or the bridge restarted'
          : `event #${step} in this recording is not a completed tool step`
        return recordingUnavailable(step, toolName || 'unknown', input, reason)
      }
      if (t.error !== undefined) throw new Error(`agy tool ${t.name} failed: ${t.error}`)
      const out = t.output
      const effTool = unwrapMcpTool(t.name, t.args).tool
      noteToolSeatFromRecording(rec, step, effTool)
      const outStr = await recoverStepOutput(rec, step, effTool, t.args, typeof out === 'string' ? out : '')
      if (effTool === 'update_steps' || effTool === 'todo_write') {
        const steps = parseChecklistSteps(t.args, outStr)
        if (steps.length > 0) {
          try {
            const sess = (exec as { agent?: { session?: { append?: (type: string, data: unknown) => void } } } | undefined)?.agent?.session
            sess?.append?.('todo/write', { todos: checklistToDshTodos(steps) })
          } catch {}
          if (outStr.trim() === '' || RE_OK.test(outStr.trim())) return formatChecklistMarkdown(steps)
        }
      }
      if (outStr !== '') return outStr
      if (out === undefined || out === null) return ''
      if (typeof out === 'string') return out
      try { return JSON.stringify(out, null, 2) } catch { return String(out) }
    },
  })
}
