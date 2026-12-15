// Issue #257: the bridge advertises `tools.listChanged` and must actually tell
// agy when the tool set changes. The host parks `/tools/wait` requests and
// wakes them on an epoch bump; the bridge script forwards the MCP notification.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { BridgeSteps, withBridgeStep } from '../../src/host/bridge-steps.ts'
import { startMcpBridge } from '../../src/host/mcp-bridge.ts'

const TOOLS = {
  schemas: () => [{ name: 'bash', description: 'run', parameters: { type: 'object' } }],
  execute: async () => ({ content: [] }),
}

function headers(bridge: { token: string }): Record<string, string> {
  return { authorization: 'Bearer ' + bridge.token }
}

test('issue #257: /tools/wait parks until the tool epoch changes', async () => {
  const bridge = await startMcpBridge({ bridgeScript: '/unused', tools: () => TOOLS, allowlist: () => '' })
  try {
    const version = await (await fetch(bridge.url + '/tools/version', { headers: headers(bridge) })).json() as { epoch: number }
    assert.equal(version.epoch, 0)
    assert.equal(bridge.toolsEpoch(), 0)

    const startedAt = Date.now()
    const waiting = fetch(bridge.url + '/tools/wait?epoch=0&timeoutMs=10000', { headers: headers(bridge) })
    await new Promise((r) => setTimeout(r, 40))
    bridge.noteToolsChanged()
    const changed = await (await waiting).json() as { epoch: number }
    assert.equal(changed.epoch, 1)
    assert.ok(Date.now() - startedAt < 2_000, 'a bump must answer the parked request immediately')

    // A request whose epoch is already current must not be parked.
    const immediate = await (await fetch(bridge.url + '/tools/wait?epoch=1&timeoutMs=10000', { headers: headers(bridge) })).json() as { epoch: number }
    assert.equal(immediate.epoch, 1)
  } finally {
    await bridge.close()
  }
})

test('issue #257: /tools includes diagnostic reason when no step binding matches', async () => {
  const bridge = await startMcpBridge({
    bridgeScript: '/unused',
    tools: () => TOOLS,
    allowlist: () => '',
    resolveStep: () => undefined,
  })
  try {
    const res = await fetch(bridge.url + '/tools', { headers: headers(bridge) })
    assert.equal(res.status, 200)
    const body = await res.json() as { tools: unknown[]; reason?: string }
    assert.deepEqual(body.tools, [])
    assert.equal(body.reason, 'no-step-binding')
  } finally {
    await bridge.close()
  }
})

test('issue #257: the tool wait route keeps the bearer check', async () => {
  const bridge = await startMcpBridge({ bridgeScript: '/unused', tools: () => TOOLS, allowlist: () => '' })
  try {
    assert.equal((await fetch(bridge.url + '/tools/version')).status, 401)
    assert.equal((await fetch(bridge.url + '/tools/wait?epoch=0')).status, 401)
  } finally {
    await bridge.close()
  }
})

test('issue #257: closing the bridge releases every parked waiter', async () => {
  const bridge = await startMcpBridge({ bridgeScript: '/unused', tools: () => TOOLS, allowlist: () => '' })
  const parked = fetch(bridge.url + '/tools/wait?epoch=0&timeoutMs=10000', { headers: headers(bridge) })
  await new Promise((r) => setTimeout(r, 20))
  await bridge.close()
  const res = await parked
  assert.equal(res.status, 200)
})

test('BridgeSteps and withBridgeStep survive a throwing onChange callback during bind and close', async () => {
  const steps = new BridgeSteps()
  const agent = { session: { id: 'sess-throw' } }
  const ac = new AbortController()
  steps.capture({
    agent,
    signal: ac.signal,
    toolStep: { declarations: [{ name: 'bash', description: 'run', parameters: { type: 'object' } }] },
  } as never)
  let shouldThrow = false
  const lease = steps.enter(agent, { sessionId: 'sess-throw', signal: ac.signal, tools: [] }, undefined, () => {
    if (shouldThrow) throw new TypeError("Cannot read properties of null (reading 'noteToolsChanged')")
  })
  assert.ok(lease)
  const yielded: string[] = []
  let boundToken = ''
  for await (const item of withBridgeStep<string>({ ...lease, serverName: 'dsh-tools-44575' }, async function* (l) {
    boundToken = l!.bind('acc-1')
    shouldThrow = true
    yield 'ok'
  })) {
    yielded.push(item)
  }
  assert.deepEqual(yielded, ['ok'])
  assert.equal(steps.resolve(boundToken), undefined)
})

test('issue #295: bindProcessRoute aliases processRoute to stepRoute on /tools and /call and unbinds back to no-step-binding', async () => {
  const steps = new BridgeSteps()
  const agent = { session: { id: 'sess-alias' } }
  const ac = new AbortController()
  const schemas = [{ name: 'bash', description: 'run', parameters: { type: 'object' } }]
  steps.capture({ agent, signal: ac.signal, toolStep: { declarations: [{ name: 'bash', description: 'run', parameters: { type: 'object' } }] } } as never)
  const bridge = await startMcpBridge({
    bridgeScript: '/unused',
    tools: () => ({
      schemas: () => schemas,
      execute: async (payload) => ({ results: [{ callId: payload.calls[0]!.id, result: { content: [{ type: 'text', text: 'aliased-ok' }] } }] }),
    }),
    allowlist: () => '',
    resolveStep: (tok) => steps.resolve(tok),
  })
  try {
    const lease = steps.enter(agent, { sessionId: 'sess-alias', signal: ac.signal, tools: schemas }, undefined, () => bridge.noteToolsChanged())!
    const stepRoute = lease.bind('acc-alias')
    const processRoute = 'proc-route-turn1'
    const unbind = bridge.bindProcessRoute(processRoute, stepRoute)
    try {
      const tRes = await fetch(bridge.url + '/tools', { headers: { ...headers(bridge), 'x-dsh-route': processRoute } })
      assert.equal(tRes.status, 200)
      const tBody = await tRes.json() as { tools: Array<{ name: string }>; reason?: string }
      assert.equal(tBody.reason, undefined)
      assert.deepEqual(tBody.tools.map((t) => t.name), ['bash'])

      const cRes = await fetch(bridge.url + '/call', {
        method: 'POST',
        headers: { ...headers(bridge), 'content-type': 'application/json', 'x-dsh-route': processRoute },
        body: JSON.stringify({ dshName: 'bash', arguments: {} }),
      })
      assert.equal(cRes.status, 200)
      const cBody = await cRes.json() as { ok: boolean; text: string }
      assert.equal(cBody.ok, true)
      assert.equal(cBody.text, 'aliased-ok')
    } finally {
      unbind()
    }
    const afterTools = await (await fetch(bridge.url + '/tools', { headers: { ...headers(bridge), 'x-dsh-route': processRoute } })).json() as { tools: unknown[]; reason?: string }
    assert.deepEqual(afterTools.tools, [])
    assert.equal(afterTools.reason, 'no-step-binding')
    const afterCall = await fetch(bridge.url + '/call', {
      method: 'POST',
      headers: { ...headers(bridge), 'content-type': 'application/json', 'x-dsh-route': processRoute },
      body: JSON.stringify({ dshName: 'bash', arguments: {} }),
    })
    assert.equal(afterCall.status, 403)
    const afterCallBody = await afterCall.json() as { reason?: string }
    assert.equal(afterCallBody.reason, 'no-step-binding')
  } finally {
    ac.abort()
    await bridge.close()
  }
})

test('issue #295: bridge.mjs suppresses identical tools/list_changed across epoch bumps and emits on real change', async () => {
  const steps = new BridgeSteps()
  const agent = { session: { id: 'sess-notify-suppress' } }
  const ac = new AbortController()
  const schemaA = [{ name: 'bash', description: 'run', parameters: { type: 'object' } }]
  const schemaB = [...schemaA, { name: 'custom_probe', description: 'probe', parameters: { type: 'object' } }]
  steps.capture({ agent, signal: ac.signal, toolStep: { declarations: schemaA } } as never)
  const bridge = await startMcpBridge({
    bridgeScript: resolve('src/host/bridge.mjs'),
    tools: () => ({
      schemas: () => schemaB,
      execute: async (payload) => ({ results: [{ callId: payload.calls[0]!.id, result: { content: [] } }] }),
    }),
    allowlist: () => '',
    resolveStep: (tok) => steps.resolve(tok),
  })
  const lease1 = steps.enter(agent, { sessionId: 'sess-notify-suppress', signal: ac.signal, tools: schemaA }, undefined, () => bridge.noteToolsChanged())!
  const processRoute = lease1.bind('acc-1')
  const child = spawn(process.execPath, [resolve('src/host/bridge.mjs')], {
    env: { DSH_MCP_URL: bridge.url, DSH_MCP_TOKEN: bridge.token, DSH_MCP_ROUTE: processRoute },
  })
  const closed = once(child, 'exit')
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const notifications: string[] = []
  const responses = new Map<number, Record<string, unknown>>()
  let waiters: Array<() => void> = []
  const reader = (async () => {
    for (;;) {
      const n = await lines.next()
      if (n.done) break
      const msg = JSON.parse(n.value) as { id?: number; method?: string }
      if (typeof msg.method === 'string' && msg.id === undefined) notifications.push(msg.method)
      if (typeof msg.id === 'number') responses.set(msg.id, msg)
      for (const w of waiters.splice(0)) w()
    }
  })()
  const rpc = async (id: number, method: string, params: unknown) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    while (!responses.has(id)) await new Promise<void>((r) => waiters.push(r))
    return responses.get(id)!
  }
  try {
    await rpc(1, 'initialize', {})
    await rpc(2, 'tools/list', {})
    // Re-enter with identical tool schemas -> epoch bumps via bindProcessRoute, notification must be suppressed
    lease1.close()
    const lease2 = steps.enter(agent, { sessionId: 'sess-notify-suppress', signal: ac.signal, tools: schemaA }, undefined, () => bridge.noteToolsChanged())!
    const step2 = lease2.bind('acc-1')
    const unbind2 = bridge.bindProcessRoute(processRoute, step2)
    await new Promise((r) => setTimeout(r, 120))
    assert.equal(notifications.length, 0, 'identical tool set must suppress tools/list_changed')

    // Now rebind with an added tool -> notification MUST fire
    unbind2()
    lease2.close()
    steps.capture({ agent, signal: ac.signal, toolStep: { declarations: schemaB } } as never)
    const lease3 = steps.enter(agent, { sessionId: 'sess-notify-suppress', signal: ac.signal, tools: schemaB }, undefined, () => bridge.noteToolsChanged())!
    const step3 = lease3.bind('acc-1')
    const unbind3 = bridge.bindProcessRoute(processRoute, step3)
    const deadline = Date.now() + 2_000
    while (notifications.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25))
    assert.deepEqual(notifications, ['notifications/tools/list_changed'])
    unbind3()
    lease3.close()
  } finally {
    child.stdin.end()
    await closed
    await reader
    ac.abort()
    await bridge.close()
  }
})
