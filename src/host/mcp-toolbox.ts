// Overflow budget fitting for the reverse MCP toolbox (stays under agy's 20k hard ceiling).
export interface ToolLike {
  name: string
  dshName?: string
  description: string
  inputSchema: Record<string, unknown>
  _meta?: Record<string, unknown>
}

export type McpTokenMetric = 'compact' | 'indent2' | 'blend'
export const DEFAULT_MCP_TOKEN_BUDGET = 18_000

const getMcpTokenMetric = (): McpTokenMetric => {
  const raw = String(process.env.DSH_AGY_MCP_TOKEN_METRIC ?? 'compact').trim().toLowerCase()
  return raw === 'indent2' || raw === 'blend' ? raw : 'compact'
}

export function estimateMcpToolsTokens(tools: readonly ToolLike[], metric: McpTokenMetric = getMcpTokenMetric()): number {
  const compact = Math.ceil(Buffer.byteLength(JSON.stringify(tools), 'utf8') / 3)
  if (metric === 'compact') return compact
  const indent2 = Math.ceil(Buffer.byteLength(JSON.stringify(tools, null, 2), 'utf8') / 3)
  return metric === 'indent2' ? indent2 : Math.max(compact, indent2)
}

const toolKey = (t: ToolLike): string => (typeof t.dshName === 'string' && t.dshName !== '' ? t.dshName : t.name)
const CORE_PREFIX_RE = /^(?:sws_|team_task_|subagent|grill_|job_|terminal_|schedule_)/
const CORE_MCP_TOOL_NAMES = new Set([
  'run_code', 'list_agents', 'wait_agent', 'send_message', 'interrupt_agent', 'ask_user_question',
  'working_directory', 'present', 'todo_write', 'read', 'write', 'edit', 'glob', 'grep', 'pwsh',
  'read_image', 'skill', 'get_goal', 'create_goal', 'update_goal', 'web_search', 'web_fetch',
  'tool_search', 'defer_execute_tool', 'workflow_lite', 'workflow', 'mnemon_recall', 'mnemon_remember',
  'mnemon_document_search', 'mnemon_runtime_memory', 'mnemon_status', 'mnemon_memory_bodies',
])
const ESSENTIAL_MCP_TOOL_NAMES = new Set([
  'run_code', 'sws_team_dispatch', 'sws_subagent', 'sws_selfcheck', 'sws_route_plan', 'sws_route_explain',
  'team_task_create', 'team_task_list', 'team_task_get', 'team_task_update', 'subagent', 'subagent_fork',
  'list_agents', 'interrupt_agent', 'send_message', 'wait_agent', 'read', 'write', 'edit', 'pwsh', 'grep',
  'glob', 'working_directory', 'job_list', 'job_output', 'job_kill', 'ask_user_question', 'todo_write',
  'present', 'skill', 'create_goal', 'get_goal', 'update_goal', 'web_fetch', 'mnemon_recall',
  'mnemon_remember', 'mnemon_document_search', 'mnemon_runtime_memory', 'mnemon_status', 'mnemon_memory_bodies',
])

export const isCoreMcpTool = (tool: ToolLike): boolean => {
  const k = toolKey(tool); return CORE_MCP_TOOL_NAMES.has(k) || CORE_PREFIX_RE.test(k)
}
export const isEssentialMcpTool = (tool: ToolLike): boolean => {
  const k = toolKey(tool); return ESSENTIAL_MCP_TOOL_NAMES.has(k) || CORE_PREFIX_RE.test(k)
}

export function fitMcpToolboxOverflow<T extends ToolLike>(
  tools: readonly T[],
  maxTokens = DEFAULT_MCP_TOKEN_BUDGET,
  log?: (message: string) => void,
): T[] {
  const metric = getMcpTokenMetric()
  const tokens = (list: readonly T[]): number => estimateMcpToolsTokens(list, metric)
  const emit = (msg: string): void => { try { log?.(msg) } catch { /* ignore */ } }
  const beforeTokens = tokens(tools)
  if (beforeTokens <= maxTokens) return [...tools]

  const pruned: string[] = []
  let compactBytes = 2 + Math.max(0, tools.length - 1)
  const nonCore: Array<{ idx: number; name: string; bytes: number }> = []
  for (let i = 0; i < tools.length; i++) {
    const t = tools[i]!
    const bytes = Buffer.byteLength(JSON.stringify(t), 'utf8')
    compactBytes += bytes
    if (!isCoreMcpTool(t) && !isEssentialMcpTool(t)) nonCore.push({ idx: i, name: toolKey(t), bytes })
  }
  nonCore.sort((a, b) => b.bytes - a.bytes)

  const dropped = new Set<number>()
  let kept = tools.length
  let current: T[] = [...tools]
  if (metric === 'compact') {
    for (const entry of nonCore) {
      if (Math.ceil(compactBytes / 3) <= maxTokens) break
      dropped.add(entry.idx)
      pruned.push(entry.name)
      compactBytes -= entry.bytes + (kept > 1 ? 1 : 0)
      kept--
    }
    if (dropped.size > 0) current = tools.filter((_, i) => !dropped.has(i))
  } else {
    for (const entry of nonCore) {
      if (tokens(current) <= maxTokens) break
      dropped.add(entry.idx)
      pruned.push(entry.name)
      current = tools.filter((_, i) => !dropped.has(i))
    }
  }

  let stage: 'enforced' | 'degraded' = 'enforced'
  if (tokens(current) > maxTokens) {
    current = tools.filter(isEssentialMcpTool)
    stage = 'degraded'
  }
  const finalTokens = tokens(current)
  if (finalTokens > maxTokens) {
    emit(`[mcp] [error] budget guard exceeded <= ${maxTokens} tokens (metric=${metric}): ${finalTokens} tokens (tools=${current.length}, stage=${stage}, pruned=${pruned.length})`)
    throw Object.assign(new Error('AGY_MCP_BUDGET_EXCEEDED'), { code: 'AGY_MCP_BUDGET_EXCEEDED', tokens: finalTokens, limit: maxTokens, tools: current.length, metric })
  }
  emit(stage === 'enforced'
    ? `[mcp] budget guard enforced <= ${maxTokens} tokens (metric=${metric}): ${tools.length} -> ${current.length} tools (${beforeTokens} -> ${finalTokens} tokens, pruned ${pruned.length} non-core: ${pruned.slice(0, 8).join(', ')}${pruned.length > 8 ? ', …' : ''})`
    : `[mcp] budget guard degraded to essential ${current.length} tools / ${finalTokens} tokens`)
  return current
}
