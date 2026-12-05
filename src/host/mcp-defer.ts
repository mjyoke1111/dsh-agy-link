// One-shot activation helpers for deferred (lazy-loaded) DSH tools within an active step.
import type { StepSchemas } from './bridge-steps.ts'

export const DEFER_EXECUTE_TOOL_NAME = 'defer_execute_tool'
export const DEFERRED_ERROR_CODES: ReadonlySet<string> = new Set(['TOOL_DEFERRED', 'DEFERRED_TOOL_NOT_LOADED', 'TOOL_NOT_LOADED', 'E_TOOL_DEFERRED'])
export const DEFERRED_TEXT_PATTERNS: readonly RegExp[] = [
  /\bdeferred\s+and\s+not\s+yet\s+loaded\b/i,
  /\bnot\s+yet\s+loaded\b[\s\S]*\bdefer_execute_tool\b/i,
]
export type McpBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

const PERMISSION_DENIAL_CODES: ReadonlySet<string> = new Set(['PERMISSION_DENIED', 'E_PERMISSION_DENIED', 'TOOL_DENIED', 'POLICY_DENIED', 'UNAUTHORIZED', 'FORBIDDEN'])
const PERMISSION_DENIAL_RE = /\b(?:permission\s+denied|policy\s+denied|not\s+allowed|unauthorized|access\s+denied)\b/i
const DEFER_KEY_ORDER = ['name', 'tool_name', 'toolName', 'tool'] as const

const upperCode = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase() : '')

function readRecords(value: unknown): Array<Record<string, unknown>> {
  if (!value || typeof value !== 'object') return []
  const rec = value as Record<string, unknown>
  const out = [rec]
  if (rec.error && typeof rec.error === 'object') out.push(rec.error as Record<string, unknown>)
  if (rec.cause && typeof rec.cause === 'object') out.push(rec.cause as Record<string, unknown>)
  return out
}

export function isPermissionDenial(value: unknown, text: string): boolean {
  for (const r of readRecords(value)) {
    if (r.denied === true || r.permissionDenied === true) return true
    if (PERMISSION_DENIAL_CODES.has(upperCode(r.code)) || PERMISSION_DENIAL_CODES.has(upperCode(r.errorCode)) || PERMISSION_DENIAL_CODES.has(upperCode(r.reason))) return true
  }
  return PERMISSION_DENIAL_RE.test(text)
}

export function isDeferredToolSignal(value: unknown, text: string): boolean {
  if (isPermissionDenial(value, text)) return false
  for (const r of readRecords(value)) {
    if (r.deferred === true || r.isDeferred === true) return true
    if (DEFERRED_ERROR_CODES.has(upperCode(r.code)) || DEFERRED_ERROR_CODES.has(upperCode(r.errorCode))) return true
    const reason = typeof r.reason === 'string' ? r.reason.trim().toLowerCase() : ''
    const status = typeof r.status === 'string' ? r.status.trim().toLowerCase() : ''
    if (reason === 'deferred' || reason === 'tool_deferred' || status === 'deferred') return true
  }
  return DEFERRED_TEXT_PATTERNS.some((re) => re.test(text))
}

export function resolveDeferActivationArgs(opts: {
  targetToolName: string
  admittedSchemas: StepSchemas | Array<{ name: string; parameters?: Record<string, unknown> }>
  allows: (name: string) => boolean
}): Record<string, string> | null {
  if (opts.targetToolName === DEFER_EXECUTE_TOOL_NAME || !opts.allows(DEFER_EXECUTE_TOOL_NAME)) return null
  const schema = opts.admittedSchemas.find((t) => t.name === DEFER_EXECUTE_TOOL_NAME)
  if (!schema) return null
  const props = (schema.parameters as { properties?: Record<string, unknown> } | undefined)?.properties
  const key = props && typeof props === 'object' ? (DEFER_KEY_ORDER.find((k) => k in props) ?? 'name') : 'name'
  return { [key]: opts.targetToolName }
}

export function annotateDeferredRetry(text: string, content: McpBlock[] | undefined, toolName: string): { text: string; content?: McpBlock[] } {
  const note = `[mcp-bridge: first call to "${toolName}" was deferred; activated via ${DEFER_EXECUTE_TOOL_NAME} and retried once]`
  return { text: text ? `${note}\n${text}` : note, ...(content ? { content: [{ type: 'text', text: note }, ...content] } : {}) }
}
