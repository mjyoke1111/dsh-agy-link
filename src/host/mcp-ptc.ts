// PTC (Programmatic Tool Calling) unfolding and run_code dispatch helpers for the reverse MCP bridge.
import { extractMcpContentBlocks } from './mcp-schema.ts'

export type PtcStepSchemas = Array<{ name: string; description: string; parameters: Record<string, unknown> }>
export interface PtcStepToolSet { view(scope?: unknown): ReadonlyMap<string, unknown> }
export interface PtcStepLike { agent: unknown; toolSet: PtcStepToolSet; schemas: PtcStepSchemas }
export interface PtcToolsServiceView { schemas(scope?: unknown, toolSet?: PtcStepToolSet): PtcStepSchemas }

const PYTHON_RE = /\bpython\b/i

export const isPtcCollapsedSchemas = (schemas: readonly { name: string }[] | undefined): boolean =>
  Boolean(schemas && schemas.length === 1 && schemas[0]?.name === 'run_code')

export function resolveStepSchemas(step: PtcStepLike | undefined, svc: PtcToolsServiceView | undefined): PtcStepSchemas {
  if (!step) return []
  if (!isPtcCollapsedSchemas(step.schemas) || !svc) return step.schemas
  try {
    const unfolded = svc.schemas(step.agent, step.toolSet)
    if (Array.isArray(unfolded) && unfolded.length > 0) {
      const admitted = step.toolSet.view(step.agent)
      const filtered = unfolded.filter((t) => admitted.has(t.name))
      if (filtered.length > 0) return filtered
    }
  } catch { /* older host mocks */ }
  return step.schemas
}

export function buildPtcCallProgram(targetName: string, targetArgs: unknown, runCodeDescription = ''): { code: string; description: string } {
  const argsJson = JSON.stringify(targetArgs ?? {})
  const code = PYTHON_RE.test(runCodeDescription)
    ? `import json\nreturn await getattr(tools, ${JSON.stringify(targetName)})(json.loads(${JSON.stringify(argsJson)}))`
    : `return await tools[${JSON.stringify(targetName)}](${argsJson});`
  return { code, description: 'mcp-bridge: ' + targetName }
}

export function resolveBridgeCallTarget(step: PtcStepLike | undefined, targetName: string, targetArgs: unknown): { name: string; args: unknown } {
  if (!step || targetName === 'run_code' || !isPtcCollapsedSchemas(step.schemas)) return { name: targetName, args: targetArgs ?? {} }
  const runCodeDesc = step.schemas.find((t) => t.name === 'run_code')?.description ?? ''
  return { name: 'run_code', args: buildPtcCallProgram(targetName, targetArgs, runCodeDesc) }
}

export function extractBridgeContentBlocks(
  settled: unknown,
): Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> | undefined {
  const direct = extractMcpContentBlocks(settled)
  if (direct) return direct
  const extras = (settled as { additionalContexts?: unknown } | null | undefined)?.additionalContexts
  if (!Array.isArray(extras)) return undefined
  for (const ctxMsg of extras) {
    const blocks = extractMcpContentBlocks(ctxMsg)
    if (blocks) return blocks
  }
  return undefined
}
