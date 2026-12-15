// Loopback MCP reverse bridge exposing DSH host tools to spawned agy processes.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { bridgeAllows, projectBridgeTools, INTERNAL_TOOL_NAMES } from '../common/bridge-tools.ts'
import { readTextCached } from '../common/fast-io.ts'
import type { PluginConfig } from '../common/types.ts'
import { bridgeExecutePayload, type BridgeExecutePayload } from './bridge-execute-payload.ts'
import type { BridgeStep, StepToolSet } from './bridge-steps.ts'
import { annotateDeferredRetry, DEFER_EXECUTE_TOOL_NAME, isDeferredToolSignal, resolveDeferActivationArgs } from './mcp-defer.ts'
import { extractBridgeContentBlocks, resolveBridgeCallTarget, resolveStepSchemas } from './mcp-ptc.ts'
import {
  agyConfigHome, agyMcpConfigPath, applySchemaDoctor, invalidateToolStateCaches, makeRegistryRestore,
  mcpRegistryTargets, mcpServerKey, sanitizeShimPath, syncStandaloneSchemaDoctor, writePrivateMcpFile,
} from './mcp-registry.ts'
import { pruneBridgeEntries, pruneDeadBridgeEntries } from './mcp-registry-prune.ts'
import { unwrapForeignServers } from './mcp-sanitize.ts'
import { AGY_MCP_SAFE_TOKEN_BUDGET, prepareMcpTools } from './mcp-schema.ts'
import { readJsonBody } from './read-json-body.ts'
import { createProcessRouteAliases, handleToolChangeRoute, ToolChangeHub } from './tool-change-hub.ts'

export { toMcpName } from '../common/bridge-tools.ts'
export { agyConfigHome, agyMcpConfigPath, mcpRegistryTargets, mcpServerKey, sanitizeShimPath, syncStandaloneSchemaDoctor, pruneDeadBridgeEntries }

export interface ToolsServiceLike {
  schemas(scope?: unknown, toolSet?: StepToolSet): Array<{ name: string; description: string; parameters: Record<string, unknown> }>
  execute(input: BridgeExecutePayload): Promise<unknown>
}
export interface McpBridge {
  bridgeScript: string; token: string; url: string; port: number
  noteToolsChanged(): void; toolsEpoch(): number
  bindProcessRoute?(processRoute: string, stepRoute: string): () => void
  close(): Promise<void>
}
export type StartedMcpBridge = McpBridge & { bindProcessRoute(processRoute: string, stepRoute: string): () => void }
export interface BridgeRegistryState {
  bridge: McpBridge | null; restores: Array<() => void>; doctorRestores?: Array<() => void>; log?: (message: string) => void
}

const MCP_MAX_BODY_BYTES = 8 * 1024 * 1024
const IS_ELECTRON = process.versions.electron !== undefined

const bearerMatches = (provided: string, expectedBuf: Buffer): boolean => {
  const a = Buffer.from(provided, 'utf8')
  return a.length === expectedBuf.length && timingSafeEqual(a, expectedBuf)
}
const sendJson = (res: ServerResponse, status: number, body: unknown): void => {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) })
  res.end(text)
}

function resultText(result: unknown): string {
  if (result == null) return ''
  const r = result as { content?: unknown; output?: unknown; text?: unknown }
  if (Array.isArray(r.content)) {
    const parts: string[] = []
    for (const b of r.content) { const blk = b as { type?: string; text?: unknown } | null; if (blk?.type === 'text' && typeof blk.text === 'string') parts.push(blk.text) }
    if (parts.length > 0) return parts.join('\n')
  }
  if (typeof r.text === 'string') return r.text
  if (typeof r.output === 'string') return r.output
  try { return JSON.stringify(result, null, 2) } catch { return String(result) }
}

function settledToolResult(result: unknown, callId: string): unknown {
  const results = (result as { results?: unknown } | null | undefined)?.results
  if (!Array.isArray(results)) return result
  const inner = (results.find((e) => (e as { callId?: unknown } | null)?.callId === callId) as { result?: unknown } | undefined)?.result
  if (inner == null) throw new Error('No settled result for this tool call')
  return inner
}

type ExecRes = { settled?: unknown; err?: unknown }
const callFailed = (r: ExecRes): boolean => r.err !== undefined || Boolean((r.settled as { isError?: boolean } | null)?.isError)
const failTextOf = (r: ExecRes, fallback = ''): string =>
  r.settled !== undefined ? resultText(r.settled) : (r.err instanceof Error ? r.err.message : String(r.err ?? fallback))

export function startMcpBridge(opts: {
  bridgeScript: string; tools: () => ToolsServiceLike | undefined; allowlist: () => string
  scope?: () => PluginConfig['mcpBridgeScope']; alwaysLoadMaxBytes?: () => number
  resolveAgent?: (sessionId: string) => unknown | Promise<unknown>
  resolveStep?: (token: string) => BridgeStep | undefined
  log?: (msg: string) => void; maxBodyBytes?: number
}): Promise<StartedMcpBridge> {
  const toolPolicy = () => bridgeAllows(opts.scope?.() ?? 'all', opts.allowlist())
  const resolveSessionAgent = async (req: IncomingMessage): Promise<unknown> => {
    const id = String(req.headers['x-dsh-session'] ?? '')
    if (!id || !opts.resolveAgent) return undefined
    const agent = await Promise.resolve(opts.resolveAgent(id))
    return agent === undefined && !id.startsWith('session-') ? await Promise.resolve(opts.resolveAgent('session-' + id)) : agent
  }
  const token = randomBytes(24).toString('hex')
  const expectedAuthBuf = Buffer.from('Bearer ' + token, 'utf8')
  const toolChanges = new ToolChangeHub()
  const routeAliases = createProcessRouteAliases(() => toolChanges.noteChanged())
  const bindProcessRoute = routeAliases.bind
  const server: Server = createServer((req, res) => {
    void (async () => {
      const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1'), url = parsedUrl.pathname
      if (!bearerMatches(String(req.headers['authorization'] ?? ''), expectedAuthBuf)) return sendJson(res, 401, { error: 'unauthorized' })
      if (await handleToolChangeRoute(toolChanges, req, res, parsedUrl, sendJson)) return
      const rawRoute = String(req.headers['x-dsh-route'] ?? '')
      const resolveBoundStep = () => opts.resolveStep?.(routeAliases.resolve(rawRoute))
      if ((req.method === 'GET' || req.method === 'POST') && (url === '/tools' || url === '/mcp/tools')) {
        const step = resolveBoundStep(), noStep = !!opts.resolveStep && !step
        const svc = opts.tools()
        if (!svc) return sendJson(res, 503, { error: 'tools service unavailable' })
        const schemas = step ? resolveStepSchemas(step, svc) : (noStep ? [] : svc.schemas(await resolveSessionAgent(req)))
        const allows = toolPolicy()
        const rawTools = projectBridgeTools(schemas, (name) => allows(name) && (name !== 'run_code' || !!step))
          .map(({ name, tool }) => ({ name, dshName: tool.name, description: tool.description, inputSchema: { type: 'object', ...tool.parameters } }))
        try {
          const tools = prepareMcpTools(rawTools, AGY_MCP_SAFE_TOKEN_BUDGET, opts.alwaysLoadMaxBytes?.() ?? 0, (m) => opts.log?.(m))
          return sendJson(res, 200, { tools, ...(noStep ? { reason: 'no-step-binding', epoch: toolChanges.current() } : {}) })
        } catch (err) {
          const b = err as { code?: string; tokens?: number; limit?: number; tools?: number }
          if (b?.code !== 'AGY_MCP_BUDGET_EXCEEDED') throw err
          return sendJson(res, 503, { error: 'AGY_MCP_BUDGET_EXCEEDED', tokens: b.tokens, limit: b.limit, tools: b.tools })
        }
      }
      if (req.method === 'POST' && (url === '/call' || url === '/mcp/call')) {
        const body = await readJsonBody(req, { maxBytes: opts.maxBodyBytes ?? MCP_MAX_BODY_BYTES })
        if (body.tooLarge) return sendJson(res, 413, { error: 'request body too large' })
        if (body.invalid) return sendJson(res, 400, { error: 'invalid JSON' })
        const parsed = body.value as { dshName?: unknown; arguments?: unknown }, svc = opts.tools()
        if (!svc) return sendJson(res, 503, { error: 'tools service unavailable' })
        const step = resolveBoundStep(), noStep = !!opts.resolveStep && !step
        const dshName = typeof parsed.dshName === 'string' ? parsed.dshName : ''
        if (!dshName || INTERNAL_TOOL_NAMES.has(dshName) || (dshName === 'run_code' && !step && !noStep)) return sendJson(res, 400, { error: 'bad tool name' })
        if (noStep) return sendJson(res, 403, { error: 'tool unavailable for this session step', reason: 'no-step-binding', epoch: toolChanges.current() })
        const stepSchemas = step ? resolveStepSchemas(step, svc) : []
        if (step && !stepSchemas.some((t) => t.name === dshName)) return sendJson(res, 403, { error: 'tool unavailable for this session step' })
        const startedAt = Date.now(), allows = toolPolicy()
        const audit = (outcome: string): void => { try { opts.log?.(`mcp call ${dshName} [${outcome}] ${Date.now() - startedAt}ms`) } catch { /* ignore */ } }
        if (!allows(dshName)) { audit('denied: bridge scope or allowlist'); return sendJson(res, 403, { error: 'tool not allowed' }) }
        try {
          const agent = step?.agent ?? await resolveSessionAgent(req), controller = new AbortController()
          const abortIfOpen = (): void => { if (!res.writableEnded) controller.abort() }
          req.once('aborted', abortIfOpen); res.once('close', abortIfOpen)
          try {
          const agentSchemas = step ? undefined : svc.schemas(agent)
          const isPtc = !step && !!agentSchemas?.some((t) => t.name === 'run_code')
          const execSignal = step ? AbortSignal.any([controller.signal, step.signal]) : controller.signal
          const executeOnce = async (targetName: string, targetArgs: unknown): Promise<ExecRes> => {
            const cid = 'agy-mcp-' + randomUUID()
            try {
              const call = resolveBridgeCallTarget(step, targetName, targetArgs)
              const invoke = () => svc.execute(bridgeExecutePayload({ callId: cid, name: call.name, args: call.args, signal: execSignal, step, agent, isPtc, allows }))
              const result = await (step?.runInInitiator ? step.runInInitiator(invoke) : invoke())
              if (step && !Array.isArray((result as { results?: unknown } | null)?.results)) throw new Error('The host returned no tool batch for this step')
              return { settled: settledToolResult(result, cid) }
            } catch (err) { return { err } }
          }
          const first = await executeOnce(dshName, parsed.arguments ?? {})
          if (callFailed(first)) {
            const failText = failTextOf(first)
            const deferArgs = isDeferredToolSignal(first.settled ?? first.err, failText) && !execSignal.aborted
              ? resolveDeferActivationArgs({ targetToolName: dshName, admittedSchemas: step ? stepSchemas : (agentSchemas ?? []), allows }) : null
            if (deferArgs !== null) {
              audit('deferred: activating via ' + DEFER_EXECUTE_TOOL_NAME)
              const act = await executeOnce(DEFER_EXECUTE_TOOL_NAME, deferArgs)
              if (callFailed(act) || execSignal.aborted) {
                const actErr = failTextOf(act, 'aborted')
                audit('deferred-activate-failed: ' + actErr.slice(0, 160))
                return sendJson(res, 422, { ok: false, error: `${failText} (${DEFER_EXECUTE_TOOL_NAME}: ${actErr})` })
              }
              const retried = await executeOnce(dshName, parsed.arguments ?? {})
              if (callFailed(retried)) {
                const retryErr = failTextOf(retried)
                audit('deferred-retry-failed: ' + retryErr.slice(0, 200))
                return sendJson(res, 422, { ok: false, error: retryErr })
              }
              audit('deferred-retried caller=' + (agent === undefined ? 'none' : 'agent'))
              const ann = annotateDeferredRetry(resultText(retried.settled), extractBridgeContentBlocks(retried.settled), dshName)
              return sendJson(res, 200, { ok: true, text: ann.text, ...(ann.content ? { content: ann.content } : {}) })
            }
            audit((first.settled !== undefined ? 'tool returned error' : 'failed: ' + failText).slice(0, 200))
            return sendJson(res, 422, { ok: false, error: failText })
          }
          audit('ok caller=' + (agent === undefined ? 'none' : 'agent'))
          const content = extractBridgeContentBlocks(first.settled)
          return sendJson(res, 200, { ok: true, text: resultText(first.settled), ...(content ? { content } : {}) })
          } finally { req.off('aborted', abortIfOpen); res.off('close', abortIfOpen) }
        } catch (e) { audit('failed: ' + String(e).slice(0, 200)); return sendJson(res, 422, { ok: false, error: String(e) }) }
      }
      sendJson(res, 404, { error: 'not found' })
    })().catch(() => { try { sendJson(res, 500, { error: 'internal' }) } catch { /* closed */ } })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.unref()
      const addr = server.address(), port = typeof addr === 'object' && addr !== null ? addr.port : 0
      opts.log?.('mcp bridge listening on 127.0.0.1:' + port)
      resolve({
        bridgeScript: opts.bridgeScript, token, url: 'http://127.0.0.1:' + port, port,
        noteToolsChanged: () => toolChanges.noteChanged(), toolsEpoch: () => toolChanges.current(),
        bindProcessRoute,
        close: () => new Promise<void>((done) => { routeAliases.clear(); toolChanges.releaseAll(); server.close(() => done()) }),
      })
    })
  })
}

export function mcpServerEntry(bridge: McpBridge, execPath: string, isElectron: boolean): { type: 'stdio'; command: string; args: string[]; env: Record<string, string> } {
  return {
    type: 'stdio', command: execPath, args: [bridge.bridgeScript],
    env: { DSH_MCP_URL: bridge.url, DSH_MCP_TOKEN: bridge.token, DSH_MCP_PID: String(process.pid), ...(isElectron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
  }
}

export function acpMcpServer(bridge: McpBridge, route: string) {
  const { command, args, env } = mcpServerEntry(bridge, process.execPath, IS_ELECTRON)
  return { name: mcpServerKey(bridge.port), command, args, env: Object.entries({ ...env, DSH_MCP_ROUTE: route }).map(([name, value]) => ({ name, value })) }
}

const registeredFilesByBridge = new WeakMap<McpBridge, Map<string, boolean>>()

export function registerBridgeMcpConfig(state: BridgeRegistryState, file: string, schemaDoctor = true): void {
  const bridge = state.bridge
  if (!bridge) return
  let files = registeredFilesByBridge.get(bridge)
  if (!files) { files = new Map(); registeredFilesByBridge.set(bridge, files) }
  if (files.get(file) === schemaDoctor) return
  files.set(file, schemaDoctor)
  state.restores.push(writeMcpConfig(file, bridge, state.log, schemaDoctor))
  bridge.noteToolsChanged()
}

export function pruneBridgeRegistryTargets(targets: readonly string[], log: (message: string) => void): void {
  for (const file of targets) try { pruneDeadBridgeEntries(file, log) } catch (err) { log(`mcp: could not prune ${file}: ${String(err)}`) }
}

export async function teardownBridgeState(state: BridgeRegistryState): Promise<void> {
  if (state.doctorRestores) { for (const undo of state.doctorRestores) undo(); state.doctorRestores = [] }
  for (const undo of state.restores) undo()
  const bridge = state.bridge
  state.bridge = null; state.restores = []
  if (bridge) { registeredFilesByBridge.delete(bridge); await bridge.close() }
}

export function writeMcpConfig(file: string, bridge: McpBridge, log?: (message: string) => void, schemaDoctor = true): () => void {
  const key = mcpServerKey(bridge.port), previous = readTextCached(file)
  let root: Record<string, unknown> = {}
  if (previous !== null) try { const v = JSON.parse(previous); if (v && typeof v === 'object') root = v as Record<string, unknown> } catch { /* ignore */ }
  const servers = (root.mcpServers && typeof root.mcpServers === 'object' ? root.mcpServers : {}) as Record<string, unknown>
  pruneBridgeEntries(servers, key)
  servers[key] = mcpServerEntry(bridge, process.execPath, IS_ELECTRON)
  const wrappedNames = schemaDoctor
    ? applySchemaDoctor(servers, { shimScript: sanitizeShimPath(bridge.bridgeScript), nodeBin: process.execPath, isElectron: IS_ELECTRON, ...(log ? { log } : {}) })
    : (unwrapForeignServers(servers), [])
  root.mcpServers = servers
  let writtenBytes = ''
  try {
    mkdirSync(dirname(file), { recursive: true })
    writtenBytes = JSON.stringify(root, null, 2) + '\n'
    writePrivateMcpFile(file, writtenBytes)
    const cleared = invalidateToolStateCaches(file, wrappedNames)
    if (cleared.length > 0) log?.('[mcp] dropped stale agy tool state for: ' + cleared.join(','))
  } catch { return () => {} }
  return makeRegistryRestore({ file, key, previous, writtenBytes })
}
