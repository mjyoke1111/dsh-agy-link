#!/usr/bin/env node
// Minimal zero-dependency stdio MCP bridge forwarding JSON-RPC 2.0 to the plugin loopback endpoint.
import { request as httpRequest } from 'node:http'
import process from 'node:process'
import { createInterface } from 'node:readline'

const URL_BASE = process.env.DSH_MCP_URL || '', TOKEN = process.env.DSH_MCP_TOKEN || ''
const SESSION = process.env.DSH_MCP_SESSION || '', ROUTE = process.env.DSH_MCP_ROUTE || '', PROTOCOL = '2024-11-05'
const rawWait = Number(process.env.DSH_MCP_STEP_WAIT_MS), STEP_WAIT_MS = Number.isFinite(rawWait) && rawWait >= 0 ? Math.floor(rawWait) : 15_000
const PARSED_URL = URL_BASE ? new URL(URL_BASE) : null
const BASE_HEADERS = {
  'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN,
  ...(SESSION ? { 'X-DSH-Session': SESSION } : {}), ...(ROUTE ? { 'X-DSH-Route': ROUTE } : {}),
}
let toolsEpoch = -1, watchingTools = false, bridgeStopped = false, lastToolsKey = null
const publicTools = (tools) => tools.map(({ _dshName, ...t }) => t)
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')

function post(path, body) {
  return new Promise((resolve, reject) => {
    if (!PARSED_URL || !TOKEN) return reject(new Error('bridge not configured (missing DSH_MCP_URL/DSH_MCP_TOKEN)'))
    const data = JSON.stringify(body)
    const req = httpRequest({ hostname: PARSED_URL.hostname, port: PARSED_URL.port || 80, method: 'POST', path, headers: { ...BASE_HEADERS, 'Content-Length': Buffer.byteLength(data) }, timeout: 600000 })
    req.on('response', (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        let parsed = null
        if (raw.trim()) try { parsed = JSON.parse(raw) } catch { /* non-JSON */ }
        resolve({ status: res.statusCode, body: parsed, raw })
      })
    })
    req.on('timeout', () => req.destroy(new Error('bridge request timed out')))
    req.on('error', reject)
    req.end(data)
  })
}

const formatHttpError = (res) =>
  res.body && typeof res.body === 'object' ? JSON.stringify(res.body) : `HTTP ${res.status}: ${typeof res.raw === 'string' && res.raw.trim() ? res.raw.trim() : '<empty response>'}`

// Antigravity validates composed tool names ("mcp_<server>-<port>_<tool>") against
// ^[a-zA-Z0-9_-]{1,64}$; with the ~20-char prefix, raw mirrored MCP names over ~44 chars
// (most github write tools) are rejected wholesale. Advertise short aliases and keep the
// original in _dshName so /call still addresses the harness-side tool.
const NAME_ALIASES = [['mcp__github-mjyoke__', 'ghm_'], ['mcp__github__', 'gh_']]
const MAX_TOOL_ALIAS_LEN = 44
const fnv1a32Hex = (s) => {
  const bytes = Buffer.from(s, 'utf8')
  let h = 0x811c9dc5
  for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(16).padStart(8, '0')
}
const shortName = (n) => {
  if (typeof n !== 'string') return n
  let a = n
  for (const [p, r] of NAME_ALIASES) if (n.startsWith(p)) { a = r + n.slice(p.length); break }
  const clean = a.replace(/[^a-zA-Z0-9_-]/g, '_')
  if (clean.length <= MAX_TOOL_ALIAS_LEN) return clean
  const hex = fnv1a32Hex(n), head = clean.slice(0, MAX_TOOL_ALIAS_LEN - 9).replace(/_+$/, '')
  return head ? `${head}_${hex}` : `t_${hex}`
}

async function fetchTools() {
  const res = await post('/tools', {})
  if (res.status !== 200) throw new Error('bridge /tools failed: ' + formatHttpError(res))
  if (!res.body || typeof res.body !== 'object' || !Array.isArray(res.body.tools)) throw new Error('bridge /tools returned invalid JSON payload: ' + formatHttpError(res))
  const tools = res.body.tools.map((t) => ({ name: shortName(t.name), description: t.description || t.dshName, inputSchema: t.inputSchema || { type: 'object' }, ...(t._meta ? { _meta: t._meta } : {}), _dshName: t.dshName }))
  return { tools, reason: typeof res.body.reason === 'string' ? res.body.reason : '', epoch: typeof res.body.epoch === 'number' ? res.body.epoch : undefined }
}

async function waitForStepEpoch(waitEpoch, deadline) {
  const remaining = deadline - Date.now()
  if (remaining <= 0 || bridgeStopped) return null
  try {
    const waited = await post(`/tools/wait?epoch=${waitEpoch}&timeoutMs=${remaining}`, {})
    if (bridgeStopped) return null
    return waited.status === 200 && typeof waited.body?.epoch === 'number' ? waited.body.epoch : waitEpoch
  } catch { return null }
}

async function resolveToolForCall(name, deadline = Date.now() + STEP_WAIT_MS) {
  let res = await fetchTools(), hit = res.tools.find((t) => t.name === name || t._dshName === name)
  if (hit || res.reason !== 'no-step-binding' || !ROUTE || STEP_WAIT_MS <= 0) return { hit, reason: res.reason }
  while (!bridgeStopped) {
    const waitEpoch = res.epoch !== undefined ? res.epoch : (toolsEpoch >= 0 ? toolsEpoch : 0)
    const nextEpoch = await waitForStepEpoch(waitEpoch, deadline)
    if (nextEpoch === null) break
    res = await fetchTools(); hit = res.tools.find((t) => t.name === name || t._dshName === name)
    if (hit || res.reason !== 'no-step-binding') return { hit, reason: res.reason }
    if (nextEpoch === waitEpoch) break
  }
  return { hit: undefined, reason: res.reason }
}

async function watchTools() {
  while (!bridgeStopped) {
    try {
      const res = await post('/tools/wait?epoch=' + toolsEpoch, {})
      if (bridgeStopped) break
      if (res.status === 200 && typeof res.body?.epoch === 'number') {
        const next = res.body.epoch
        if (toolsEpoch !== -1 && next !== toolsEpoch) {
          let notify = true
          try {
            const snapshot = await fetchTools()
            if (snapshot.reason === 'no-step-binding') notify = false
            else {
              const nextKey = JSON.stringify(publicTools(snapshot.tools))
              if (ROUTE !== '' && lastToolsKey !== null && nextKey === lastToolsKey) notify = false
              lastToolsKey = nextKey
            }
          } catch { /* fallback to notify so real changes aren't missed */ }
          if (notify) send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
        }
        toolsEpoch = next; continue
      }
    } catch { /* host restarting */ }
    if (bridgeStopped) break
    await new Promise((r) => { const t = setTimeout(r, 2_000); t.unref?.() })
  }
}

async function handle(id, method, params) {
  if (method === 'initialize') {
    send({ jsonrpc: '2.0', id, result: { protocolVersion: PROTOCOL, capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'dsh-agy-link-bridge', version: '0.3.0' } } })
    if (!watchingTools) { watchingTools = true; void watchTools() }
    return
  }
  if (method.startsWith('notifications/')) return
  if (method === 'tools/list') {
    const res = await fetchTools(), pub = publicTools(res.tools)
    if (res.reason !== 'no-step-binding') lastToolsKey = JSON.stringify(pub)
    return send({ jsonrpc: '2.0', id, result: { tools: pub } })
  }
  if (method === 'tools/call') {
    const name = params?.name, args = params?.arguments || {}, deadline = Date.now() + STEP_WAIT_MS
    let { hit, reason } = await resolveToolForCall(name, deadline)
    if (!hit) return send({ jsonrpc: '2.0', id, error: { code: -32602, message: `unknown tool: ${name}${reason ? ` (${reason})` : ''}` } })
    try {
      let res = await post('/call', { dshName: hit._dshName, arguments: args })
      while (res.status === 403 && res.body?.reason === 'no-step-binding' && ROUTE && STEP_WAIT_MS > 0 && !bridgeStopped) {
        const waitEpoch = typeof res.body.epoch === 'number' ? res.body.epoch : (toolsEpoch >= 0 ? toolsEpoch : 0)
        const nextEpoch = await waitForStepEpoch(waitEpoch, deadline)
        if (nextEpoch === null) break
        const refreshed = await resolveToolForCall(name, deadline)
        if (refreshed.hit) {
          hit = refreshed.hit
          res = await post('/call', { dshName: hit._dshName, arguments: args })
          continue
        }
        if (refreshed.reason !== 'no-step-binding') {
          return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'ERROR: {"error":"tool unavailable for this session step"}' }], isError: true } })
        }
        break
      }
      if (res.status !== 200 || res.body?.ok !== true) return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'ERROR: ' + formatHttpError(res) }], isError: true } })
      const content = Array.isArray(res.body.content) && res.body.content.length > 0 ? res.body.content : [{ type: 'text', text: res.body.text || '' }]
      return send({ jsonrpc: '2.0', id, result: { content } })
    } catch (e) { return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'ERROR: ' + String(e) }], isError: true } }) }
  }
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} })
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + method } })
}

createInterface({ input: process.stdin, terminal: false }).on('line', (line) => {
  const text = line.trim()
  if (!text) return
  let msg
  try { msg = JSON.parse(text) } catch { return }
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return
  if (msg.id === undefined) void handle(null, msg.method, msg.params).catch(() => {})
  else void handle(msg.id, msg.method, msg.params).catch((e) => send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String(e) } }))
})
process.stdin.on('end', () => { bridgeStopped = true; process.exit(0) })
