// Issue #257: the bridge advertises `tools.listChanged` and must actually tell
// agy when the tool set changes. The host parks `/tools/wait` requests and
// wakes them on an epoch bump; the bridge script forwards the MCP notification.
import assert from 'node:assert/strict'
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
