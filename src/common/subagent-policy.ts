export const RESTRICTED_NATIVE_SUBAGENT_TOOLS = new Set(['invoke_subagent', 'define_subagent', 'manage_subagents', 'browser_subagent'])
export function isRestrictedNativeSubagentTool(name: string): boolean {
  const n = name.trim().toLowerCase()
  return n !== '' && !n.startsWith('mcp_') && !n.startsWith('mcp__') && RESTRICTED_NATIVE_SUBAGENT_TOOLS.has(n)
}
export const NATIVE_SUBAGENTS_DISABLED_NOTICE = 'Native AGY subagent tools (`invoke_subagent`, `define_subagent`, `manage_subagents`, `browser_subagent`) are DISABLED for this session. Do NOT invoke them. Handle sub-tasks directly in this turn or use the bridged DSH MCP tools when exposed.'
export const formatRestrictedSubagentWarning = (toolName: string): string => `Native AGY subagent tools are disabled in DSH settings (nativeSubagents=false). Blocked/flagged \`${toolName}\`; use DSH tools or execute directly in this turn.`
