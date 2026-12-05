// Foreign stdio MCP server wrapper/unwrapper and tools/list schema repair.
import { enforceArrayItems, sanitizeMcpSchema } from './mcp-schema.ts'

export const SANITIZE_TARGET_ENV = 'DSH_AGY_MCP_TARGET'
export const SANITIZE_SHIM_NAME = 'mcp-sanitize.mjs'
export const MAX_WRAPPED_SPEC_CHARS = 6_000

export interface StdioServerSpec {
  command: string
  args?: unknown[]
  env?: Record<string, unknown>
  [key: string]: unknown
}

export interface WrapOptions { shimScript: string; nodeBin: string; isElectron: boolean }
export interface WrapServersOptions extends WrapOptions {
  skipKey?: (key: string) => boolean
  onSkip?: (key: string, reason: 'unwrappable' | 'too-large' | 'missing-shim') => void
}
export interface SanitizedTools { tools: unknown[]; repaired: string[] }

const isPlainObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

export function unwrapServerSpec(spec: unknown): StdioServerSpec | null {
  if (!isPlainObj(spec) || !isPlainObj(spec.env)) return null
  const raw = spec.env[SANITIZE_TARGET_ENV]
  if (typeof raw !== 'string' || raw === '') return null
  try {
    const parsed = JSON.parse(raw) as unknown
    return isPlainObj(parsed) && typeof parsed.command === 'string' ? (parsed as StdioServerSpec) : null
  } catch {
    return null
  }
}

export const isSanitizeWrapper = (spec: unknown): boolean => unwrapServerSpec(spec) !== null

export function wrapServerSpec(spec: StdioServerSpec, opts: WrapOptions): StdioServerSpec | null {
  if (typeof spec.command !== 'string' || spec.command === '') return null
  if (isSanitizeWrapper(spec)) return spec
  const serialized = JSON.stringify({ ...spec })
  if (serialized.length > MAX_WRAPPED_SPEC_CHARS) return null
  const env: Record<string, unknown> = isPlainObj(spec.env) ? { ...spec.env } : {}
  env[SANITIZE_TARGET_ENV] = serialized
  if (opts.isElectron) env.ELECTRON_RUN_AS_NODE = '1'
  return { ...spec, type: 'stdio', command: opts.nodeBin, args: [opts.shimScript], env }
}

export function wrapForeignServers(servers: Record<string, unknown>, opts: WrapServersOptions): { wrapped: string[]; skipped: string[] } {
  const wrapped: string[] = []
  const skipped: string[] = []
  const skipKey = opts.skipKey ?? (() => false)
  for (const [key, value] of Object.entries(servers)) {
    if (skipKey(key)) continue
    const original = unwrapServerSpec(value)
    if (original !== null) {
      const live = isPlainObj(value) && Array.isArray(value.args) ? value.args[0] : undefined
      if (live === opts.shimScript && isPlainObj(value) && value.command === opts.nodeBin) {
        wrapped.push(key)
        continue
      }
      const reWrapped = wrapServerSpec(original, opts)
      if (reWrapped === null) { skipped.push(key); opts.onSkip?.(key, 'unwrappable'); continue }
      servers[key] = reWrapped
      wrapped.push(key)
      continue
    }
    if (!isPlainObj(value) || typeof value.command !== 'string' || value.command === '') {
      skipped.push(key); opts.onSkip?.(key, 'unwrappable'); continue
    }
    const next = wrapServerSpec(value as StdioServerSpec, opts)
    if (next === null) { skipped.push(key); opts.onSkip?.(key, 'too-large'); continue }
    servers[key] = next
    wrapped.push(key)
  }
  return { wrapped, skipped }
}

export function unwrapForeignServers(servers: Record<string, unknown>): string[] {
  const restored: string[] = []
  for (const [key, value] of Object.entries(servers)) {
    const original = unwrapServerSpec(value)
    if (original === null) continue
    servers[key] = original
    restored.push(key)
  }
  return restored
}

export function sanitizeToolSchema(raw: unknown): Record<string, unknown> {
  return enforceArrayItems(sanitizeMcpSchema(isPlainObj(raw) ? raw : {}))
}

export function sanitizeTools(tools: unknown): SanitizedTools {
  if (!Array.isArray(tools)) return { tools: [], repaired: [] }
  const repaired: string[] = []
  const out = tools.map((tool) => {
    if (!isPlainObj(tool)) return tool
    const before = JSON.stringify(tool.inputSchema ?? {})
    const inputSchema = sanitizeToolSchema(tool.inputSchema)
    if (JSON.stringify(inputSchema) !== before) repaired.push(typeof tool.name === 'string' ? tool.name : '(unnamed)')
    return { ...tool, inputSchema }
  })
  return { tools: out, repaired }
}
