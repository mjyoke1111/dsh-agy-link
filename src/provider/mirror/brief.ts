import { parseChecklistSteps, summarizeChecklist } from '../../common/checklist.ts'
import { unwrapMcpTool } from './args.ts'

const CMD_TOOLS = new Set(['run_command', 'execute_command', 'ops_bash', 'bash', 'sh', 'shell'])
const READ_TOOLS = new Set(['view_file', 'read_file', 'read'])
const WRITE_TOOLS = new Set(['write_to_file', 'create_file', 'write_file'])
const EDIT_TOOLS = new Set(['replace_file_content', 'edit_file', 'edit'])
const SEARCH_TOOLS = new Set(['grep_search', 'search', 'ops_grep', 'ops_glob', 'glob', 'find_by_name', 'search_files', 'search_file_content', 'grep'])
const FETCH_TOOLS = new Set(['read_url_content', 'web_fetch', 'fetch_web_page'])
const LIST_TOOLS = new Set(['list_dir', 'list_directory', 'ls'])

export function toolStepBrief(toolName: string, args: unknown, server?: string): string {
  const { tool: effTool, input: a, server: unwrappedServer } = unwrapMcpTool(toolName, args)
  const effServer = server ?? unwrappedServer
  const pickStr = (...keys: string[]): string => {
    for (const k of keys) { const v = a[k]; if (typeof v === 'string' && v.trim()) return v.trim() }
    return ''
  }
  if (CMD_TOOLS.has(effTool)) { const c = pickStr('CommandLine', 'command_line', 'Command', 'command', 'Cmd', 'cmd'); return c ? '$ ' + c.slice(0, 80) : 'run command' }
  if (READ_TOOLS.has(effTool)) return 'read ' + (pickStr('AbsolutePath', 'absolute_path', 'Path', 'path', 'TargetFile', 'File') || 'file')
  if (WRITE_TOOLS.has(effTool)) return 'write ' + (pickStr('TargetFile', 'target_file', 'Path', 'path', 'AbsolutePath', 'File') || 'file')
  if (EDIT_TOOLS.has(effTool)) return 'edit ' + (pickStr('TargetFile', 'target_file', 'Path', 'path', 'AbsolutePath', 'File') || 'file')
  if (SEARCH_TOOLS.has(effTool)) {
    const raw = a.pattern ?? a.Pattern ?? a.query ?? a.Query ?? a.SearchPattern
    const pat = Array.isArray(raw) ? raw.join(', ') : (typeof raw === 'string' ? raw.trim() : '')
    return pat ? 'search ' + pat.slice(0, 80) : 'search'
  }
  if (effTool === 'search_web' || effTool === 'web_search') return 'search web ' + pickStr('query', 'Query', 'search_query', 'q')
  if (FETCH_TOOLS.has(effTool)) return 'fetch ' + (pickStr('Url', 'url', 'target_url', 'targetUrl') || 'url')
  if (LIST_TOOLS.has(effTool)) return 'ls ' + (pickStr('DirectoryPath', 'directory_path', 'Path', 'path', 'AbsolutePath') || '.')
  if (effTool === 'manage_task') { const act = pickStr('Action', 'action') || 'manage', id = pickStr('TaskId', 'taskId', 'task_id'); return id ? `task ${act} ${id}` : `task ${act}` }
  if (effTool === 'schedule') {
    const p = pickStr('Prompt', 'prompt'), c = pickStr('CronExpression', 'cron_expression'), d = pickStr('DurationSeconds', 'duration_seconds')
    const t = c ? 'cron ' + c : d ? d + 's' : ''
    return t ? 'schedule ' + t : (p ? 'schedule ' + p.slice(0, 40) : 'schedule')
  }
  if (effTool === 'invoke_subagent') {
    const subs = a.Subagents ?? a.subagents
    const first = Array.isArray(subs) && subs.length > 0 ? (subs[0] as { Role?: unknown; TypeName?: unknown }) : undefined
    const subRole = typeof first?.Role === 'string' ? first.Role : typeof first?.TypeName === 'string' ? first.TypeName : ''
    let role = (pickStr('Role', 'role', 'TypeName', 'typeName') || subRole).trim()
    if (role.startsWith('"') && role.endsWith('"')) { try { role = JSON.parse(role) } catch {} }
    return role ? 'subagent: ' + role : 'invoke subagent'
  }
  if (effTool === 'send_message') { const r = pickStr('Recipient', 'recipient', 'to'); return r ? 'msg ' + r : 'send message' }
  if (effTool === 'update_steps' || effTool === 'todo_write') {
    const steps = parseChecklistSteps(a)
    if (steps.length > 0) { const s = summarizeChecklist(steps); return `steps: ${s.done}/${s.total}${s.activeTitle ? ` · ${s.activeTitle.slice(0, 60)}` : ''}` }
    return 'update steps'
  }
  if (effTool === 'update_focus') { const f = pickStr('focus', 'Focus', 'title', 'Title'); return f ? 'focus: ' + f.slice(0, 80) : 'update focus' }
  return effServer ? `${effServer}: ${effTool}` : effTool
}
