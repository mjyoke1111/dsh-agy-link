import { unwrapMcpTool } from '../../host/mirror-tool.ts'

export function formatRunningToolFallback(toolName: string, rawArgs: unknown): string {
  const { tool, input: a } = unwrapMcpTool(toolName, rawArgs)
  const str = (...keys: string[]): string => {
    for (const k of keys) {
      const v = a[k]
      if (typeof v === 'string' && v.trim() !== '') return v.trim()
      if (typeof v === 'number' && Number.isFinite(v)) return String(v)
    }
    return ''
  }
  if (tool === 'schedule') {
    const cron = str('CronExpression', 'cron_expression')
    const dur = str('DurationSeconds', 'duration_seconds')
    const prompt = str('Prompt', 'prompt')
    const timing = cron ? `cron ${cron}` : dur ? `${dur}s timer` : 'schedule'
    return prompt ? `Schedule active (${timing}): ${prompt}` : `Schedule active (${timing})`
  }
  const cmd = str('CommandLine', 'command_line', 'command', 'cmd')
  const taskId = str('TaskId', 'taskId', 'task_id', 'bgTaskId')
  if (cmd) return `Tool is running as a background task${taskId ? ` (${taskId})` : ''}: ${cmd}`
  return taskId ? `Tool is running as a background task (${taskId})` : 'Tool is running as a background task'
}
