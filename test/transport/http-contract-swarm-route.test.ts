// HTTP contract for GET /plugins/agy-link/swarm.
//
// Pins default status snapshot, mode=board & minutes window filtering across
// managed pool account homes, query validation, 405 method gating, 500 error
// envelope, and router auth enforcement.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fakeReq, invoke, setup, spy } from './http-contract-helpers.ts'

function makeBrainConversation(
  home: string,
  convId: string,
  transcriptLines: readonly Record<string, unknown>[],
  mtimeMs?: number,
): void {
  const logsDir = join(home, '.gemini', 'antigravity-cli', 'brain', convId, '.system_generated', 'logs')
  mkdirSync(logsDir, { recursive: true })
  const compact = join(logsDir, 'transcript.jsonl')
  writeFileSync(compact, transcriptLines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8')
  if (mtimeMs !== undefined) {
    const dt = new Date(mtimeMs)
    utimesSync(compact, dt, dt)
  }
}

test('GET /plugins/agy-link/swarm returns HTTP 200 with valid default JSON shape', async () => {
  const s = setup()
  const res = await s.call('/plugins/agy-link/swarm', fakeReq('GET', '/plugins/agy-link/swarm'))
  assert.equal(res.status(), 200)
  assert.equal(res.headers()['Content-Type'], 'application/json; charset=utf-8')

  const body = res.json() as Record<string, unknown>
  assert.deepEqual(Object.keys(body).sort(), ['mode', 'ok', 'text', 'windowMinutes'])
  assert.equal(body.ok, true)
  assert.equal(body.mode, 'status')
  assert.equal(body.windowMinutes, 90)
  assert.equal(typeof body.text, 'string')
  assert.match(body.text as string, /Swarm:|No active Antigravity swarm workers/)
})

test('GET /plugins/agy-link/swarm inspects pool account homes and honors mode=board&minutes=30', async (t) => {
  const accDir = mkdtempSync(join(tmpdir(), 'agy-swarm-route-'))
  t.after(() => rmSync(accDir, { recursive: true, force: true }))

  const now = Date.now()
  const coordId = 'a1111111-2222-3333-4444-555555555555'
  const recentIso = new Date(now - 2 * 60_000).toISOString()
  const olderIso = new Date(now - 60 * 60_000).toISOString()

  makeBrainConversation(
    accDir,
    coordId,
    [
      { type: 'USER_INPUT', content: '/swarm route check', created_at: olderIso },
      {
        type: 'PLANNER_RESPONSE',
        created_at: recentIso,
        tool_calls: [
          { name: 'swarm', args: { action: '"title"', title: '"HTTP Swarm Contract"' } },
          { name: 'post_message', args: { text: '"Kickoff from coordinator."' } },
        ],
      },
    ],
    now - 1_000,
  )

  makeBrainConversation(
    accDir,
    'b2222222-2222-3333-4444-555555555555',
    [
      { type: 'USER_INPUT', content: '[swarm] new board message' },
      { type: 'USER_INPUT', content: `sender=${coordId} for @api-worker: build route` },
      {
        type: 'PLANNER_RESPONSE',
        created_at: recentIso,
        tool_calls: [
          { name: 'post_message', args: { text: '"Route handler ready."' } },
          { name: 'run_command', args: { toolSummary: '"Running contract suite"' } },
        ],
      },
    ],
    now,
  )

  makeBrainConversation(
    accDir,
    'c3333333-2222-3333-4444-555555555555',
    [
      { type: 'USER_INPUT', content: '[swarm] new board message' },
      { type: 'USER_INPUT', content: `sender=${coordId} for @old-worker: finished earlier` },
      {
        type: 'PLANNER_RESPONSE',
        created_at: olderIso,
        tool_calls: [
          { name: 'post_message', args: { text: '"Older worker note."' } },
          { name: 'swarm_wait', args: {} },
        ],
      },
    ],
    now - 60 * 60_000,
  )

  const getAccounts = spy([{ id: 'acc-swarm', dir: accDir }])
  const s = setup({ pool: { getAccounts } })

  // Default status (90m) includes both fresh and 60m-old workers.
  const statusRes = await s.call('/plugins/agy-link/swarm', fakeReq('GET', '/plugins/agy-link/swarm'))
  assert.equal(statusRes.status(), 200)
  assert.equal(getAccounts.calls.length, 1)
  const statusBody = statusRes.json() as { ok: boolean; mode: string; windowMinutes: number; text: string }
  assert.equal(statusBody.ok, true)
  assert.equal(statusBody.mode, 'status')
  assert.equal(statusBody.windowMinutes, 90)
  assert.match(statusBody.text, /Swarm: HTTP Swarm Contract/)
  assert.match(statusBody.text, /Workers \(2: 1 working · 1 waiting\):/)
  assert.match(statusBody.text, /@api-worker \[WORKING/)
  assert.match(statusBody.text, /@old-worker \[WAITING/)

  // mode=board&minutes=30 hides the Workers list and filters out the 60m-old worker.
  const boardRes = await s.call('/plugins/agy-link/swarm', fakeReq('GET', '/plugins/agy-link/swarm?mode=board&minutes=30'))
  assert.equal(boardRes.status(), 200)
  const boardBody = boardRes.json() as { ok: boolean; mode: string; windowMinutes: number; text: string }
  assert.deepEqual(Object.keys(boardBody).sort(), ['mode', 'ok', 'text', 'windowMinutes'])
  assert.equal(boardBody.ok, true)
  assert.equal(boardBody.mode, 'board')
  assert.equal(boardBody.windowMinutes, 30)
  assert.match(boardBody.text, /Swarm: HTTP Swarm Contract/)
  assert.doesNotMatch(boardBody.text, /Workers \(/)
  assert.match(boardBody.text, /Board \(2 posts/)
  assert.match(boardBody.text, /@api-worker: Route handler ready\./)
  assert.doesNotMatch(boardBody.text, /Older worker note\./)

  // mode=status&minutes=30 shows only the worker within 30m.
  const narrowedRes = await s.call('/plugins/agy-link/swarm', fakeReq('GET', '/plugins/agy-link/swarm?mode=status&minutes=30'))
  assert.equal(narrowedRes.status(), 200)
  const narrowedBody = narrowedRes.json() as { ok: boolean; mode: string; windowMinutes: number; text: string }
  assert.equal(narrowedBody.windowMinutes, 30)
  assert.match(narrowedBody.text, /Workers \(1: 1 working\):/)
  assert.match(narrowedBody.text, /@api-worker/)
  assert.doesNotMatch(narrowedBody.text, /@old-worker/)
})

test('GET /plugins/agy-link/swarm normalizes invalid or extreme query parameters safely', async () => {
  const s = setup()
  const cases: Array<[string, string, number]> = [
    ['/?minutes=0', 'status', 90],
    ['/?minutes=-15', 'status', 90],
    ['/?minutes=abc', 'status', 90],
    ['/?minutes=12.5', 'status', 90],
    ['/?minutes=999999', 'status', 7 * 24 * 60],
    ['/?mode=BOARD&minutes=15', 'board', 15],
    ['/?mode=invalid&minutes=45', 'status', 45],
  ]
  for (const [url, expectedMode, expectedMinutes] of cases) {
    const res = await s.call('/plugins/agy-link/swarm', fakeReq('GET', url))
    assert.equal(res.status(), 200, url)
    const body = res.json() as { ok: boolean; mode: string; windowMinutes: number; text: string }
    assert.equal(body.ok, true, url)
    assert.equal(body.mode, expectedMode, url)
    assert.equal(body.windowMinutes, expectedMinutes, url)
    assert.equal(typeof body.text, 'string', url)
  }
})

test('/plugins/agy-link/swarm rejects non-GET methods with HTTP 405 before touching services', async () => {
  const getAccounts = spy([])
  const s = setup({ pool: { getAccounts } })
  const route = s.route('/plugins/agy-link/swarm')

  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const res = await invoke(route, fakeReq(method, '/plugins/agy-link/swarm'))
    assert.equal(res.status(), 405, method)
    assert.deepEqual(res.json(), { ok: false, error: 'GET only' }, method)
  }
  assert.equal(getAccounts.calls.length, 0)

  // Missing method defaults to GET via methodOf().
  const noMethodRes = await invoke(route, { url: '/plugins/agy-link/swarm?minutes=10', on: () => undefined })
  assert.equal(noMethodRes.status(), 200)
  assert.equal((noMethodRes.json() as { windowMinutes: number }).windowMinutes, 10)
})

test('GET /plugins/agy-link/swarm returns HTTP 500 with { ok: false, error } on unexpected read failure', async (t) => {
  // 1) Exception from pool account lookup (caught by runRoute).
  const throwingSetup = setup({
    pool: {
      getAccounts: () => {
        throw new Error('pool read boom')
      },
    },
  })
  const boomRes = await throwingSetup.call('/plugins/agy-link/swarm', fakeReq('GET', '/plugins/agy-link/swarm'))
  assert.equal(boomRes.status(), 500)
  assert.deepEqual(boomRes.json(), { ok: false, error: 'pool read boom' })

  // 2) Internal readSwarmStatus failure (coordinator transcript.jsonl is a directory -> EISDIR -> result.ok === false).
  const badDir = mkdtempSync(join(tmpdir(), 'agy-swarm-eisdir-'))
  t.after(() => rmSync(badDir, { recursive: true, force: true }))
  const badCoordId = 'd4444444-2222-3333-4444-555555555555'
  mkdirSync(
    join(badDir, '.gemini', 'antigravity-cli', 'brain', badCoordId, '.system_generated', 'logs', 'transcript.jsonl'),
    { recursive: true },
  )
  makeBrainConversation(badDir, 'e5555555-2222-3333-4444-555555555555', [
    { type: 'USER_INPUT', content: '[swarm] new board message' },
    { type: 'USER_INPUT', content: `sender=${badCoordId} for @broken-worker: read coord` },
  ])
  const eisdirSetup = setup({ pool: { getAccounts: () => [{ id: 'acc-bad', dir: badDir }] } })
  const failRes = await eisdirSetup.call('/plugins/agy-link/swarm', fakeReq('GET', '/plugins/agy-link/swarm'))
  assert.equal(failRes.status(), 500)
  const failBody = failRes.json() as { ok: boolean; error: string }
  assert.equal(failBody.ok, false)
  assert.match(failBody.error, /swarm status failed:/)
})

test('GET /plugins/agy-link/swarm is protected by the router auth guard', async () => {
  const s = setup({
    connection: () => ({ requestRejection: () => 401 as const }),
  })
  const res = await s.call('/plugins/agy-link/swarm', fakeReq('GET', '/plugins/agy-link/swarm'))
  assert.equal(res.status(), 401)
  assert.deepEqual(res.json(), { ok: false, error: 'authentication required' })
})
