// Reverse MCP Bridge schema hardening for Google Antigravity (Go RE2 + Gemini + toolbox budget).
import { DEFAULT_MCP_TOKEN_BUDGET as AGY_MCP_SAFE_TOKEN_BUDGET, estimateMcpToolsTokens, fitMcpToolboxOverflow } from './mcp-toolbox.ts'
export { DEFAULT_MCP_TOKEN_BUDGET as AGY_MCP_SAFE_TOKEN_BUDGET, estimateMcpToolsTokens } from './mcp-toolbox.ts'

export interface McpToolDef { name: string; dshName: string; description: string; inputSchema: Record<string, unknown>; _meta?: Record<string, unknown> }
export const AGY_ALWAYS_LOAD_META: Readonly<Record<string, boolean>> = { 'antigravity/alwaysLoad': true }

const RE2_UNSUPPORTED_RE = /\(\?[=!<]|(^|[^\\])(?:\\\\)*\\[1-9]/
const SURROGATE_RE = /\\u([dD][89abAB][0-9a-fA-F]{2})\\u([dD][c-fC-F][0-9a-fA-F]{2})/g
const BMP_RE = /\\u([0-9a-fA-F]{4})/g, ES2015_RE = /\\u\{([0-9a-fA-F]+)\}/g
const REF_RE = /^#\/(?:\$defs|definitions)\/(.+)$/, TILDE1_RE = /~1/g, TILDE0_RE = /~0/g
const SCHEMA_MAP_KEYS = new Set(['properties', '$defs', 'definitions', 'patternProperties', 'dependentSchemas'])
const TRIM_CAPS = [320, 180, 100, 60, 32] as const
const TITLE_ONLY = new Set(['title']), DESC_AND_TITLE = new Set(['description', 'title'])
const isPlainObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

export function sanitizeRe2Pattern(raw: string): { pattern?: string; note?: string } {
  if (!raw) return {}
  let converted = raw
  if (raw.includes('\\u')) {
    converted = raw
      .replace(SURROGATE_RE, (_m, hi: string, lo: string) =>
        `\\x{${(0x10000 + ((Number.parseInt(hi, 16) - 0xd800) << 10) + (Number.parseInt(lo, 16) - 0xdc00)).toString(16).toUpperCase()}}`)
      .replace(BMP_RE, (_m, h: string) => `\\x{${h.toUpperCase()}}`)
      .replace(ES2015_RE, (_m, h: string) => `\\x{${h.toUpperCase()}}`)
  }
  return RE2_UNSUPPORTED_RE.test(converted) ? { note: `Pattern: /${raw}/` } : { pattern: converted }
}

function resolveRef(ref: string, rootDefs: Record<string, unknown>, seen: ReadonlySet<string>): Record<string, unknown> | null {
  if (seen.has(ref)) return null
  const m = REF_RE.exec(ref)
  const target = m?.[1] ? rootDefs[m[1].replace(TILDE1_RE, '/').replace(TILDE0_RE, '~')] : undefined
  return isPlainObj(target) ? target : null
}

function mergeObjects(base: Record<string, unknown>, extra: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base, ...extra }
  if (isPlainObj(base.properties) && isPlainObj(extra.properties)) out.properties = { ...base.properties, ...extra.properties }
  if (Array.isArray(base.required) || Array.isArray(extra.required)) {
    const req = new Set<string>()
    for (const src of [base.required, extra.required]) if (Array.isArray(src)) for (const x of src) if (typeof x === 'string') req.add(x)
    if (req.size > 0) out.required = [...req]
  }
  return out
}

function sanitizeNode(node: Record<string, unknown>, rootDefs: Record<string, unknown>, seenRefs: ReadonlySet<string>, depth: number): Record<string, unknown> {
  if (depth > 16) return { type: 'object' }
  let cur: Record<string, unknown> = { ...node }
  if (typeof cur.$ref === 'string') {
    const ref = cur.$ref, resolved = resolveRef(ref, rootDefs, seenRefs)
    delete cur.$ref
    if (resolved) { const nextSeen = new Set(seenRefs); nextSeen.add(ref); cur = mergeObjects(sanitizeNode(resolved, rootDefs, nextSeen, depth + 1), cur) }
  }
  if (Array.isArray(cur.allOf)) {
    const branches = cur.allOf; delete cur.allOf
    for (const b of branches) if (isPlainObj(b)) cur = mergeObjects(cur, sanitizeNode(b, rootDefs, seenRefs, depth + 1))
  }
  for (const unionKey of ['anyOf', 'oneOf'] as const) {
    if (!Array.isArray(cur[unionKey])) continue
    const nonNull = (cur[unionKey] as unknown[]).filter((b): b is Record<string, unknown> => isPlainObj(b) && b.type !== 'null')
    delete cur[unionKey]
    if (nonNull.length === 1) cur = mergeObjects(sanitizeNode(nonNull[0]!, rootDefs, seenRefs, depth + 1), cur)
    else if (nonNull.length > 1) {
      let merged: Record<string, unknown> = {}, allEnum = true
      const enumVals: unknown[] = []
      for (const b of nonNull) {
        const clean = sanitizeNode(b, rootDefs, seenRefs, depth + 1)
        if (Array.isArray(clean.enum)) enumVals.push(...clean.enum); else allEnum = false
        merged = mergeObjects(merged, clean)
      }
      if (allEnum && enumVals.length > 0) merged.enum = [...new Set(enumVals)]
      cur = mergeObjects(merged, cur)
    }
  }
  delete cur.$schema; delete cur.$id; delete cur.$comment; delete cur.examples; delete cur.$defs; delete cur.definitions
  if (Array.isArray(cur.type)) {
    const nonNull = cur.type.filter((t): t is string => typeof t === 'string' && t !== 'null')
    cur.type = cur.items !== undefined && nonNull.includes('array') ? 'array'
      : cur.properties !== undefined && nonNull.includes('object') ? 'object' : (nonNull[0] ?? 'string')
  }
  if ('const' in cur) { if (cur.enum === undefined) cur.enum = [cur.const]; delete cur.const }
  if (Array.isArray(cur.enum)) {
    const filtered = cur.enum.filter((v) => v !== '' && v !== null)
    if (filtered.length > 0) cur.enum = filtered; else delete cur.enum
  }
  if (typeof cur.pattern === 'string') {
    const checked = sanitizeRe2Pattern(cur.pattern)
    if (checked.pattern !== undefined) cur.pattern = checked.pattern
    else {
      delete cur.pattern
      if (checked.note) {
        const prev = typeof cur.description === 'string' ? cur.description.trim() : ''
        cur.description = prev ? `${prev} (${checked.note})` : checked.note
      }
    }
  }
  if (isPlainObj(cur.properties)) {
    const nextProps: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(cur.properties)) nextProps[k] = isPlainObj(v) ? sanitizeNode(v, rootDefs, seenRefs, depth + 1) : v
    cur.properties = nextProps
  }
  if (cur.type === 'array' || cur.items !== undefined) {
    cur.type = 'array'
    const items = isPlainObj(cur.items) ? sanitizeNode(cur.items, rootDefs, seenRefs, depth + 1) : null
    cur.items = items && Object.keys(items).length > 0 ? items : { type: 'string' }
  }
  if (isPlainObj(cur.additionalProperties)) cur.additionalProperties = sanitizeNode(cur.additionalProperties, rootDefs, seenRefs, depth + 1)
  return cur
}

export function findArraysMissingItems(node: unknown, path = ''): string[] {
  const out: string[] = []
  const walk = (v: unknown, at: string, d: number, isMap: boolean): void => {
    if (d > 40 || v === null || typeof v !== 'object') return
    if (Array.isArray(v)) { v.forEach((item, i) => walk(item, `${at}[${i}]`, d + 1, false)); return }
    const rec = v as Record<string, unknown>
    if (!isMap && rec.type === 'array' && rec.items === undefined) out.push(at || '(root)')
    for (const [k, val] of Object.entries(rec)) walk(val, at ? `${at}.${k}` : k, d + 1, !isMap && SCHEMA_MAP_KEYS.has(k))
  }
  walk(node, path, 0, false)
  return out
}

export function enforceArrayItems<T>(node: T): T {
  const walk = (v: unknown, d: number, isMap: boolean): void => {
    if (d > 40 || v === null || typeof v !== 'object') return
    if (Array.isArray(v)) { for (const item of v) walk(item, d + 1, false); return }
    const rec = v as Record<string, unknown>
    if (!isMap) {
      if (rec.items !== undefined) {
        if (rec.type !== 'array') rec.type = 'array'
        if (!isPlainObj(rec.items) || Object.keys(rec.items).length === 0) rec.items = { type: 'string' }
      } else if (rec.type === 'array') rec.items = { type: 'string' }
    }
    for (const [k, val] of Object.entries(rec)) walk(val, d + 1, !isMap && SCHEMA_MAP_KEYS.has(k))
  }
  walk(node, 0, false)
  return node
}

export function sanitizeMcpSchema(raw: Record<string, unknown>): Record<string, unknown> {
  const defs: Record<string, unknown> = { ...(isPlainObj(raw.definitions) ? raw.definitions : {}), ...(isPlainObj(raw.$defs) ? raw.$defs : {}) }
  const clean = sanitizeNode(raw, defs, new Set(), 0)
  if (clean.type === undefined) clean.type = 'object'
  return clean
}

function stripSchemaKeys(node: unknown, dropKeys: ReadonlySet<string>, minDepth: number, depth = 0): unknown {
  if (!isPlainObj(node)) return node
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(node)) {
    if (depth >= minDepth && dropKeys.has(k)) continue
    if (k === 'properties' && isPlainObj(v)) {
      const next: Record<string, unknown> = {}
      for (const [pk, pv] of Object.entries(v)) next[pk] = stripSchemaKeys(pv, dropKeys, minDepth, depth + 1)
      out[k] = next
    } else out[k] = isPlainObj(v) ? stripSchemaKeys(v, dropKeys, minDepth, depth + 1) : v
  }
  return out
}

function trimDescriptions(node: unknown, maxLen: number): unknown {
  if (!isPlainObj(node)) return node
  const out: Record<string, unknown> = { ...node }
  const cap = !isPlainObj(out.properties) && (out.type === 'object' || out.type === undefined) ? Math.max(maxLen, 120) : maxLen
  if (typeof out.description === 'string' && out.description.length > cap) out.description = out.description.slice(0, Math.max(12, cap - 1)).trimEnd() + '…'
  if (isPlainObj(out.properties)) {
    const next: Record<string, unknown> = {}
    for (const [pk, pv] of Object.entries(out.properties)) next[pk] = trimDescriptions(pv, maxLen)
    out.properties = next
  }
  if (isPlainObj(out.items)) out.items = trimDescriptions(out.items, maxLen)
  return out
}

export const stripNestedDescriptions = (node: unknown, depth = 0): unknown => stripSchemaKeys(node, DESC_AND_TITLE, 1, depth)
export const estimateToolWireBytes = (t: McpToolDef): number => Buffer.byteLength(JSON.stringify({ name: t.name, description: t.description, inputSchema: t.inputSchema }), 'utf8')

function applyAlwaysLoadPolicy(tools: McpToolDef[], alwaysLoadMaxBytes: number): McpToolDef[] {
  const cap = Number.isFinite(alwaysLoadMaxBytes) && alwaysLoadMaxBytes > 0 ? Math.floor(alwaysLoadMaxBytes) : 0
  if (cap === 0) return tools
  return tools.map((t) => {
    if (estimateToolWireBytes(t) <= cap) return t
    const { ['antigravity/alwaysLoad']: _d, ...restMeta } = t._meta ?? {}, { _meta: _m, ...restTool } = t
    return Object.keys(restMeta).length > 0 ? { ...restTool, _meta: restMeta } : restTool
  })
}

export function prepareMcpTools(rawTools: readonly McpToolDef[], maxTokens = AGY_MCP_SAFE_TOKEN_BUDGET, alwaysLoadMaxBytes = 0, log?: (message: string) => void): McpToolDef[] {
  let tools: McpToolDef[] = rawTools.map((t) => ({ ...t, inputSchema: enforceArrayItems(sanitizeMcpSchema(t.inputSchema)), _meta: { ...AGY_ALWAYS_LOAD_META, ...(t._meta ?? {}) } }))
  if (estimateMcpToolsTokens(tools) <= maxTokens) return applyAlwaysLoadPolicy(tools, alwaysLoadMaxBytes)
  tools = tools.map((t) => ({ ...t, inputSchema: stripSchemaKeys(t.inputSchema, TITLE_ONLY, 0) as Record<string, unknown> }))
  if (estimateMcpToolsTokens(tools) <= maxTokens) return applyAlwaysLoadPolicy(tools, alwaysLoadMaxBytes)
  tools = tools.map((t) => ({ ...t, inputSchema: stripNestedDescriptions(t.inputSchema) as Record<string, unknown> }))
  if (estimateMcpToolsTokens(tools) <= maxTokens) return applyAlwaysLoadPolicy(tools, alwaysLoadMaxBytes)
  for (const cap of TRIM_CAPS) {
    tools = tools.map((t) => ({ ...t, description: t.description.length > cap ? t.description.slice(0, cap - 1).trimEnd() + '…' : t.description, inputSchema: trimDescriptions(t.inputSchema, cap) as Record<string, unknown> }))
    if (estimateMcpToolsTokens(tools) <= maxTokens) return applyAlwaysLoadPolicy(tools, alwaysLoadMaxBytes)
  }
  return applyAlwaysLoadPolicy(fitMcpToolboxOverflow(tools, maxTokens, log), alwaysLoadMaxBytes)
}

export function extractMcpContentBlocks(result: unknown): Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> | undefined {
  const content = (result as { content?: unknown } | null | undefined)?.content
  if (!Array.isArray(content)) return undefined
  const blocks: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> = []
  let hasImage = false
  for (const b of content) {
    if (!b || typeof b !== 'object') continue
    const blk = b as { type?: unknown; text?: unknown; data?: unknown; mimeType?: unknown; mediaType?: unknown }
    if (blk.type === 'text' && typeof blk.text === 'string') blocks.push({ type: 'text', text: blk.text })
    else if (blk.type === 'image' && typeof blk.data === 'string' && blk.data) {
      const mimeType = typeof blk.mimeType === 'string' && blk.mimeType ? blk.mimeType : typeof blk.mediaType === 'string' && blk.mediaType ? blk.mediaType : 'image/png'
      blocks.push({ type: 'image', data: blk.data, mimeType }); hasImage = true
    }
  }
  return hasImage ? blocks : undefined
}
