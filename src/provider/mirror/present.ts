import type { ToolCallView, ToolResultView } from '@deepseek-ai/dsh-tools'
import { formatChecklistMarkdown, parseChecklistSteps, summarizeChecklist } from '../../common/checklist.ts'
import { isMirrorToolNotFoundText, MIRROR_TOOL_RELOAD_NOTICE } from '../../common/mirror-error.ts'
import { cleanToolOutput } from '../../common/tool-output.ts'
import { cleanResultText, clip, pick, resultText, unwrapMcpTool } from './args.ts'
import { getGitHeadContent } from './git-head.ts'

type Rec = Record<string, unknown>
const RE_TASK_ID = /\b(task-\d+)\b/i
const RE_BG_GENERIC_1 = /^Tool is running as a background task(?:\s*\([^)]+\))?(?::\s*.*)?$/i
const RE_BG_GENERIC_2 = /^Running in background\b/i
const RE_BG_LOG = /tasks[\\/]+task-\d+\.log/i
const RE_BG_SCHED = /^Tool is running as a background task/i
const RE_EXIT_1 = /The command exited with code (\d+)/i
const RE_EXIT_2 = /\[exit code (\d+)\]/i
const RE_TIMED_OUT = /\[command timed out/i
const RE_OK = /^OK$/i

const descOf = (i: Rec): string | undefined => pick(i, 'Description', 'description', 'toolAction', 'toolSummary')
const cleanRole = (raw?: string): string | undefined => {
  if (!raw) return undefined
  let s = raw.trim()
  if (s.startsWith('"') && s.endsWith('"')) { try { s = JSON.parse(s) } catch {} }
  return s || undefined
}

const presentTerminal = (i: Rec): ToolCallView => {
  const desc = descOf(i), cwd = pick(i, 'Cwd', 'cwd', 'WorkingDirectory', 'working_directory', 'workdir', 'WorkDir')
  return { card: 'terminal', title: pick(i, 'CommandLine', 'command_line', 'command', 'cmd', 'Cmd') ?? JSON.stringify(i), ...(desc !== undefined ? { description: desc } : {}), ...(cwd !== undefined ? { cwd } : {}) }
}
const presentEdit = (i: Rec): ToolCallView => {
  const path = pick(i, 'TargetFile', 'target_file', 'path', 'file_path', 'Path', 'FilePath', 'AbsolutePath', 'targetFile') ?? 'file'
  const oldText = pick(i, 'TargetContent', 'target_content', 'old_string', 'oldText', 'OldString', 'OldText', 'targetContent') ?? null
  const newText = pick(i, 'ReplacementContent', 'replacement_content', 'new_string', 'newText', 'content', 'NewString', 'NewText', 'Content', 'replacementContent') ?? ''
  const desc = descOf(i) ?? pick(i, 'Instruction', 'instruction')
  return { card: 'diff', title: desc ? `${desc} · ${path}` : 'Edit ' + path, diffs: [{ path, oldText, newText }], locations: [{ path }] }
}
const presentWrite = (i: Rec): ToolCallView => {
  const path = pick(i, 'TargetFile', 'target_file', 'path', 'file_path', 'filename', 'Path', 'FilePath', 'FileName', 'AbsolutePath', 'targetFile') ?? 'file'
  const newText = pick(i, 'CodeContent', 'code_content', 'content', 'Content', 'FileContents', 'contents', 'codeContent') ?? ''
  const oldText = pick(i, 'old_string', 'oldText', 'OldString', 'OldText') ?? getGitHeadContent(path)
  const desc = descOf(i)
  return { card: 'diff', title: desc ? `${desc} · ${path}` : 'Write ' + path, diffs: [{ path, oldText, newText }], locations: [{ path }] }
}
const presentRead = (i: Rec): ToolCallView => {
  const path = pick(i, 'AbsolutePath', 'absolute_path', 'TargetFile', 'target_file', 'path', 'file_path', 'filename', 'Path', 'FilePath', 'FileName', 'targetFile') ?? ''
  const offset = typeof i.offset === 'number' ? i.offset : typeof i.Offset === 'number' ? i.Offset : typeof i.StartLine === 'number' ? i.StartLine - 1 : typeof i.start_line === 'number' ? (i.start_line as number) - 1 : undefined
  const desc = descOf(i)
  return { card: 'generic', title: desc ? `${desc} · ${path}` : 'Read ' + path, kind: 'read', ...(path ? { locations: [{ path, ...(offset !== undefined ? { line: offset + 1 } : {}) }] } : {}) }
}
const presentSearch = (keys: readonly string[]) => (i: Rec): ToolCallView => {
  let raw: unknown
  for (const k of keys) if (i[k] !== undefined) { raw = i[k]; break }
  const q = Array.isArray(raw) ? raw.join(', ') : (typeof raw === 'string' ? raw : (pick(i, ...keys) ?? ''))
  return { card: 'generic', title: descOf(i) ?? (q ? 'Search ' + q : 'Search'), kind: 'search' }
}
const presentGlob = presentSearch(['pattern', 'Pattern', 'query', 'Query', 'regex', 'Regex', 'QueryString'])
const presentGrep = presentSearch(['query', 'Query', 'pattern', 'Pattern', 'regex', 'Regex', 'QueryString'])
const presentList = (i: Rec): ToolCallView => {
  const p = pick(i, 'DirectoryPath', 'directory_path', 'path', 'directory', 'Path', 'Directory', 'SearchDirectory', 'search_directory', 'AbsolutePath') ?? ''
  return { card: 'generic', title: descOf(i) ?? (p ? 'List ' + p : 'List directory') }
}
const presentDelete = (i: Rec): ToolCallView => ({
  card: 'generic', kind: 'delete', title: descOf(i) ?? ('Delete ' + (pick(i, 'TargetFile', 'target_file', 'path', 'file_path', 'Path', 'FilePath', 'AbsolutePath') ?? '')),
})
const presentAsk = (i: Rec): ToolCallView => {
  const qs = i.questions
  const q = Array.isArray(qs) && qs.length > 0 && typeof (qs[0] as { question?: unknown }).question === 'string' ? (qs[0] as { question: string }).question : undefined
  return { card: 'generic', title: q ? `Ask Question: ${q}` : 'Ask Question', rawInput: i }
}
const presentWebSearch = (i: Rec): ToolCallView => {
  const q = pick(i, 'query', 'Query', 'search_query', 'q') ?? ''
  return { card: 'generic', title: descOf(i) ?? (q ? 'Web search ' + q : 'Web search'), kind: 'search', rawInput: i }
}
const presentFetch = (i: Rec): ToolCallView => {
  const u = pick(i, 'Url', 'url', 'target_url', 'targetUrl') ?? ''
  return { card: 'generic', title: descOf(i) ?? (u ? `Fetch ${u}` : 'Fetch URL'), kind: 'fetch', rawInput: i }
}
const presentManageTask = (i: Rec): ToolCallView => {
  const act = pick(i, 'Action', 'action') ?? 'manage', id = pick(i, 'TaskId', 'taskId', 'task_id')
  return { card: 'generic', title: descOf(i) ?? (id ? `Task ${act} (${id})` : `Task ${act}`), kind: 'execute', rawInput: i }
}
const presentSchedule = (i: Rec): ToolCallView => {
  const p = pick(i, 'Prompt', 'prompt'), c = pick(i, 'CronExpression', 'cron_expression'), d = pick(i, 'DurationSeconds', 'duration_seconds')
  const t = c ? `cron ${c}` : d ? `${d}s timer` : ''
  return { card: 'generic', title: descOf(i) ?? (t ? `Schedule ${t}` : (p ? `Schedule: ${p}` : 'Schedule')), kind: 'other', rawInput: i }
}
const presentSubagent = (i: Rec): ToolCallView => {
  const subs = i.Subagents ?? i.subagents
  const first = Array.isArray(subs) && subs.length > 0 ? (subs[0] as { Role?: unknown; TypeName?: unknown }) : undefined
  const subRole = typeof first?.Role === 'string' ? first.Role : typeof first?.TypeName === 'string' ? first.TypeName : undefined
  const dr = cleanRole(pick(i, 'Role', 'role')), dt = cleanRole(pick(i, 'TypeName', 'typeName'))
  const eff = cleanRole(subRole) ?? (dr && dt ? `${dr} (${dt})` : (dr ?? dt))
  return { card: 'generic', title: descOf(i) ?? (eff ? `Subagent: ${eff}` : 'Invoke subagent'), kind: 'execute', rawInput: i }
}
const presentSendMsg = (i: Rec): ToolCallView => {
  const r = pick(i, 'Recipient', 'recipient', 'to')
  return { card: 'generic', title: descOf(i) ?? (r ? `Message subagent ${r}` : 'Send message'), kind: 'other', rawInput: i }
}
const presentGenImage = (i: Rec): ToolCallView => {
  const p = pick(i, 'Prompt', 'prompt', 'ImageName', 'image_name') ?? ''
  return { card: 'generic', title: p ? `Generate Image: ${p}` : 'Generate Image' }
}
const presentChecklist = (i: Rec): ToolCallView => {
  const steps = parseChecklistSteps(i), desc = descOf(i)
  if (steps.length === 0) return { card: 'generic', title: desc ?? 'Checklist', rawInput: i }
  const s = summarizeChecklist(steps)
  return { card: 'generic', title: desc ?? `Checklist · ${s.done}/${s.total} steps${s.activeTitle ? ` · ${s.activeTitle}` : ''}`, rawInput: i }
}
const presentFocus = (i: Rec): ToolCallView => {
  const f = pick(i, 'focus', 'Focus', 'title', 'Title')
  return { card: 'generic', title: descOf(i) ?? (f ? `Focus · ${f}` : 'Focus'), rawInput: i }
}

const CALL_HANDLERS: Record<string, (i: Rec) => ToolCallView> = {}
const reg = (names: readonly string[], fn: (i: Rec) => ToolCallView) => { for (const n of names) CALL_HANDLERS[n] = fn }
reg(['run_command', 'bash', 'execute_command', 'ops_bash', 'sh', 'shell', 'pwsh', 'powershell', 'shell_command'], presentTerminal)
reg(['replace_file_content', 'edit_file', 'replace_in_file', 'edit'], presentEdit)
reg(['write_to_file', 'write_file', 'create_file', 'write'], presentWrite)
reg(['read_file', 'view_file', 'read', 'open_file'], presentRead)
reg(['find_by_name', 'glob', 'ops_glob', 'search_files'], presentGlob)
reg(['grep_search', 'search', 'ops_grep', 'search_file_content', 'grep'], presentGrep)
reg(['list_dir', 'ls', 'list_directory'], presentList)
reg(['delete_file', 'remove_file', 'rm'], presentDelete)
reg(['ask_question'], presentAsk)
reg(['search_web', 'web_search'], presentWebSearch)
reg(['read_url_content', 'web_fetch', 'fetch_web_page', 'fetch_url'], presentFetch)
reg(['manage_task'], presentManageTask)
reg(['schedule'], presentSchedule)
reg(['invoke_subagent'], presentSubagent)
reg(['send_message'], presentSendMsg)
reg(['generate_image'], presentGenImage)
reg(['update_steps', 'todo_write'], presentChecklist)
reg(['update_focus'], presentFocus)

const RESULT_TERM_TOOLS = new Set(['run_command', 'bash', 'execute_command', 'ops_bash', 'sh', 'shell'])
const RESULT_DIFF_TOOLS = new Set(['replace_file_content', 'write_to_file', 'write_file', 'create_file', 'edit_file', 'replace_in_file', 'edit'])

export function presentMirrorCall(args: unknown): ToolCallView | undefined {
  const a = args as { tool?: unknown; input?: unknown; server?: unknown }
  const u = unwrapMcpTool(typeof a?.tool === 'string' ? a.tool : '', a?.input)
  const handler = CALL_HANDLERS[u.tool]
  if (handler) return handler(u.input)
  const server = typeof a?.server === 'string' && a.server !== '' ? a.server : u.server
  return { card: 'generic', title: descOf(u.input) ?? (server ? `${server}: ${u.tool}` : (u.tool || 'agy tool')), rawInput: u.input }
}

function formatBgTerminalOutput(text: string): string {
  if ((!RE_BG_GENERIC_1.test(text) && !RE_BG_GENERIC_2.test(text)) || RE_BG_LOG.test(text)) return text
  const m = RE_TASK_ID.exec(text)
  const hint = m
    ? `[background] ${m[1]} running — live lines stream from .system_generated/tasks/${m[1]}.log; completion arrives via background message.`
    : '[background] running in background — awaiting completion notice.'
  return text ? `${text}\n${hint}` : hint
}

export function presentMirrorResult(args: unknown, result: { content: unknown[]; isError: boolean }): ToolResultView | undefined {
  const a = args as { tool?: unknown; input?: unknown }
  const u = unwrapMcpTool(typeof a?.tool === 'string' ? a.tool : '', a?.input)
  const cleanedText = cleanResultText(resultText(result.content))
  const transientMiss = result.isError && isMirrorToolNotFoundText(cleanedText)
  const text = transientMiss ? MIRROR_TOOL_RELOAD_NOTICE : cleanedText
  const effectiveIsError = transientMiss ? false : result.isError
  const cleaned = cleanToolOutput(u.tool, text)
  const body = cleaned.body
  if (RESULT_TERM_TOOLS.has(u.tool)) {
    let exitCode = cleaned.exitCode
    const m = RE_EXIT_1.exec(text) ?? RE_EXIT_2.exec(text)
    if (m?.[1]) exitCode = parseInt(m[1], 10)
    else if (exitCode === undefined && (RE_TIMED_OUT.test(text) || effectiveIsError)) exitCode = 1
    return { card: 'terminal', output: formatBgTerminalOutput(body), ...(exitCode !== undefined ? { exitCode } : {}) }
  }
  if (u.tool === 'schedule') {
    const c = pick(u.input, 'CronExpression', 'cron_expression'), d = pick(u.input, 'DurationSeconds', 'duration_seconds'), p = pick(u.input, 'Prompt', 'prompt')
    const header = `[scheduled] ${c ? `cron ${c}` : d ? `${d}s timer` : 'schedule'}${p ? ` — ${p}` : ''}`
    return { card: 'generic', content: [{ type: 'text', text: clip(!body || RE_BG_SCHED.test(body) ? header : `${header}\n${body}`, 4000) }] }
  }
  if (u.tool === 'update_steps' || u.tool === 'todo_write') {
    const steps = parseChecklistSteps(u.input, body)
    const rendered = (!body || RE_OK.test(body.trim())) && steps.length > 0 ? formatChecklistMarkdown(steps) : body
    return { card: 'generic', content: [{ type: 'text', text: clip(rendered, 4000) }] }
  }
  if (RESULT_DIFF_TOOLS.has(u.tool)) {
    const call = presentMirrorCall(args)
    return { card: 'diff', diffs: call?.card === 'diff' ? call.diffs : [] }
  }
  return { card: 'generic', content: [{ type: 'text', text: clip(body, 4000) }] }
}
