// Regression tests for Antigravity tool-name rejection (fork issue: "every agent is
// facing mcp__github__create_pull_request failures"):
// agy composes bridged tool names as `mcp_<server>-<port>_<tool>` (~20-char prefix) and
// validates against ^[a-zA-Z0-9_-]{1,64}$, so raw mirrored names over ~44 chars (most
// github write tools) were dropped wholesale with "encountered invalid tool" in agy logs.
// bridge.mjs now advertises short aliases (gh_ / ghm_) while addressing /call by the
// original dshName, and raises the default step-wait budget (DSH_MCP_STEP_WAIT_MS).
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'

const ACP_PREFIX = 'mcp_dsh-tools-34955_' // worst-case server+port prefix agy prepends

const RAW_TOOLS = [
  { name: 'mcp__github__create_pull_request', dshName: 'mcp__github__create_pull_request', description: 'create PR', inputSchema: { type: 'object' } },
  { name: 'mcp__github__add_reply_to_pull_request_comment', dshName: 'mcp__github__add_reply_to_pull_request_comment', description: 'reply', inputSchema: { type: 'object' } },
  { name: 'mcp__github-mjyoke__update_pull_request_branch', dshName: 'mcp__github-mjyoke__update_pull_request_branch', description: 'update branch', inputSchema: { type: 'object' } },
  { name: 'mcp__github-mjyoke__list_repository_collaborators', dshName: 'mcp__github-mjyoke__list_repository_collaborators', description: 'collab', inputSchema: { type: 'object' } },
  { name: 'bash', dshName: 'bash', description: 'bash', inputSchema: { type: 'object' } },
]

async function withMockBridgeTarget(
  handler: (urlPath: string, body: string) => { status: number; contentType?: string; body: string },
  fn: (url: string) => Promise<void>,
): Promise<void> {
  const srv = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const reply = handler(req.url ?? '/', Buffer.concat(chunks).toString('utf8'))
      res.writeHead(reply.status, { 'Content-Type': reply.contentType ?? 'text/plain; charset=utf-8' })
      res.end(reply.body)
    })
  })
  await new Promise<void>((done) => srv.listen(0, '127.0.0.1', () => done()))
  const addr = srv.address() as { port: number }
  try {
    await fn(`http://127.0.0.1:${addr.port}`)
  } finally {
    await new Promise<void>((done) => srv.close(() => done()))
  }
}

test('tools/list advertises short aliases that survive agy 64-char composed-name validation', async () => {
  await withMockBridgeTarget((path) => {
    if (path === '/tools') return { status: 200, contentType: 'application/json', body: JSON.stringify({ tools: RAW_TOOLS }) }
    return { status: 404, body: 'not found' }
  }, async (url) => {
    const child = spawn(process.execPath, [resolve('src/host/bridge.mjs')], { env: { DSH_MCP_URL: url, DSH_MCP_TOKEN: 'tok' } })
    const closed = once(child, 'exit')
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const rpc = async (method: string, params: unknown) => {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n')
      return JSON.parse((await lines.next()).value!)
    }
    try {
      const res = await rpc('tools/list', {})
      const names = (res.result.tools as Array<{ name: string }>).map((t) => t.name)
      assert.deepEqual(names.sort(), [
        'bash',
        'gh_add_reply_to_pull_request_comment',
        'gh_create_pull_request',
        'ghm_list_repository_collaborators',
        'ghm_update_pull_request_branch',
      ])
      for (const name of names) {
        assert.match(ACP_PREFIX + name, /^[a-zA-Z0-9_-]{1,64}$/, `composed name for ${name} violates agy validation`)
      }
    } finally {
      child.stdin.end()
      await closed
    }
  })
})

test('tools/call with an alias addresses the original dshName on /call', async () => {
  let lastCallBody = ''
  await withMockBridgeTarget((path, body) => {
    if (path === '/tools') return { status: 200, contentType: 'application/json', body: JSON.stringify({ tools: RAW_TOOLS }) }
    if (path === '/call') {
      lastCallBody = body
      return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, content: [{ type: 'text', text: 'PR #1 created' }] }) }
    }
    return { status: 404, body: 'not found' }
  }, async (url) => {
    const child = spawn(process.execPath, [resolve('src/host/bridge.mjs')], { env: { DSH_MCP_URL: url, DSH_MCP_TOKEN: 'tok' } })
    const closed = once(child, 'exit')
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const rpc = async (method: string, params: unknown) => {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n')
      return JSON.parse((await lines.next()).value!)
    }
    try {
      const res = await rpc('tools/call', { name: 'gh_create_pull_request', arguments: { owner: 'o', repo: 'r' } })
      assert.equal(res.result.isError, undefined)
      assert.equal(res.result.content[0].text, 'PR #1 created')
      const sent = JSON.parse(lastCallBody) as { dshName: string; arguments: Record<string, unknown> }
      assert.equal(sent.dshName, 'mcp__github__create_pull_request')
      assert.deepEqual(sent.arguments, { owner: 'o', repo: 'r' })
    } finally {
      child.stdin.end()
      await closed
    }
  })
})

test('tools/call still resolves a raw (unaliased) name for backward compatibility', async () => {
  let lastCallBody = ''
  await withMockBridgeTarget((path, body) => {
    if (path === '/tools') return { status: 200, contentType: 'application/json', body: JSON.stringify({ tools: RAW_TOOLS }) }
    if (path === '/call') {
      lastCallBody = body
      return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, content: [{ type: 'text', text: 'ok' }] }) }
    }
    return { status: 404, body: 'not found' }
  }, async (url) => {
    const child = spawn(process.execPath, [resolve('src/host/bridge.mjs')], { env: { DSH_MCP_URL: url, DSH_MCP_TOKEN: 'tok' } })
    const closed = once(child, 'exit')
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const rpc = async (method: string, params: unknown) => {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n')
      return JSON.parse((await lines.next()).value!)
    }
    try {
      const res = await rpc('tools/call', { name: 'mcp__github__create_pull_request', arguments: { owner: 'o', repo: 'r' } })
      assert.equal(res.result.isError, undefined)
      assert.equal((JSON.parse(lastCallBody) as { dshName: string }).dshName, 'mcp__github__create_pull_request')
    } finally {
      child.stdin.end()
      await closed
    }
  })
})

test('tools/list deterministically compacts & hashes >44-char non-github MCP tool names and round-trips /call', async () => {
  const longRaw = 'mcp__enterprise_cluster_manager__synchronize_distributed_workflow_pipelines_v2'
  const extraTools = [...RAW_TOOLS, { name: longRaw, dshName: longRaw, description: 'long op', inputSchema: { type: 'object' } }]
  let lastCallBody = ''
  await withMockBridgeTarget((path, body) => {
    if (path === '/tools') return { status: 200, contentType: 'application/json', body: JSON.stringify({ tools: extraTools }) }
    if (path === '/call') { lastCallBody = body; return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, content: [{ type: 'text', text: 'synced' }] }) } }
    return { status: 404, body: 'not found' }
  }, async (url) => {
    const child = spawn(process.execPath, [resolve('src/host/bridge.mjs')], { env: { DSH_MCP_URL: url, DSH_MCP_TOKEN: 'tok' } })
    const closed = once(child, 'exit')
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const rpc = async (id: number, method: string, params: unknown) => {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      return JSON.parse((await lines.next()).value!)
    }
    try {
      const listRes = await rpc(1, 'tools/list', {})
      const names = (listRes.result.tools as Array<{ name: string }>).map((t) => t.name)
      const compacted = names.find((n) => n.startsWith('mcp__enterprise_cluster_manager'))
      assert.ok(compacted, 'expected deterministically compacted alias for long tool name')
      assert.ok(compacted.length <= 44, `compacted alias too long: ${compacted.length}`)
      assert.match(ACP_PREFIX + compacted, /^[a-zA-Z0-9_-]{1,64}$/)
      const callRes = await rpc(2, 'tools/call', { name: compacted, arguments: { dryRun: true } })
      assert.equal(callRes.result.isError, undefined)
      assert.equal((JSON.parse(lastCallBody) as { dshName: string }).dshName, longRaw)
    } finally {
      child.stdin.end()
      await closed
    }
  })
})

test('step-wait default is 15s (overridable via DSH_MCP_STEP_WAIT_MS)', async () => {
  const src = await import('node:fs').then((fs) => fs.readFileSync(resolve('src/host/bridge.mjs'), 'utf8'))
  assert.match(src, /: 15_000\b/)
  assert.match(src, /DSH_MCP_STEP_WAIT_MS/)
})
