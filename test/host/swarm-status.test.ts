import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { defaultConfig, PROVIDER_ID } from '../../src/common/types.ts'
import { agySlashCommandDefinitions } from '../../src/host/agy-slash-commands.ts'
import { dispatchCommand } from '../../src/host/commands/registry.ts'
import type { CommandDeps } from '../../src/host/commands/shared.ts'
import {
  collectSwarmSnapshots,
  formatSwarmAge,
  parseSwarmSubcommand,
  readSwarmStatus,
  unquoteSwarmArg,
} from '../../src/host/commands/swarm-status.ts'

function makeBrainConversation(
  home: string,
  convId: string,
  transcriptLines: readonly Record<string, unknown>[],
  opts?: { fullLines?: readonly Record<string, unknown>[]; mtimeMs?: number },
): string {
  const logsDir = join(home, '.gemini', 'antigravity-cli', 'brain', convId, '.system_generated', 'logs')
  mkdirSync(logsDir, { recursive: true })
  const compact = join(logsDir, 'transcript.jsonl')
  writeFileSync(compact, transcriptLines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8')
  if (opts?.fullLines) {
    writeFileSync(
      join(logsDir, 'transcript_full.jsonl'),
      opts.fullLines.map((l) => JSON.stringify(l)).join('\n') + '\n',
      'utf8',
    )
  }
  if (opts?.mtimeMs !== undefined) {
    const dt = new Date(opts.mtimeMs)
    utimesSync(compact, dt, dt)
  }
  return compact
}

function makeFakeDeps(homeDir: string): CommandDeps {
  return {
    cfg: () => defaultConfig(),
    bin: () => null,
    version: () => null,
    auth: () => null,
    catalog: () => ({} as never),
    store: () => ({} as never),
    lastRun: () => null,
    setOverride: () => {},
    runDoctor: async () => '',
    pool: () => ({ getAccounts: () => [{ id: 'acc1', dir: homeDir }] } as never),
  } as unknown as CommandDeps
}

function seedConcurrentSwarms(dir: string, now: number): { coordA: string; coordB: string } {
  const coordA = 'aaaa1111-1111-2222-3333-444455556666'
  const coordB = 'bbbb2222-1111-2222-3333-444455556666'

  // Swarm A (newer): 1 working, 1 done
  makeBrainConversation(
    dir,
    coordA,
    [
      { type: 'USER_INPUT', content: '/swarm release', created_at: '2026-12-06T09:40:00Z' },
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-06T09:41:00Z',
        tool_calls: [
          { name: 'swarm', args: { action: '"title"', title: '"Alpha Release"' } },
          { name: 'post_message', args: { text: '"Alpha kickoff"' } },
        ],
      },
    ],
    { mtimeMs: now - 15_000 },
  )
  makeBrainConversation(
    dir,
    'a1111111-0000-0000-0000-000000000001',
    [
      { type: 'USER_INPUT', content: '[swarm] new board message' },
      { type: 'USER_INPUT', content: `sender=${coordA} for @builder: build` },
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-06T09:59:50Z',
        tool_calls: [{ name: 'run_command', args: { toolSummary: '"Building package"' } }],
      },
    ],
    { mtimeMs: now - 10_000 },
  )
  makeBrainConversation(
    dir,
    'a2222222-0000-0000-0000-000000000002',
    [
      { type: 'USER_INPUT', content: '[swarm] new board message' },
      { type: 'USER_INPUT', content: `sender=${coordA} for @qa: verify` },
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-06T09:58:00Z',
        tool_calls: [
          { name: 'post_message', args: { text: '"[done] Alpha checks green"' } },
          { name: 'swarm_wait', args: {} },
        ],
      },
    ],
    { mtimeMs: now - 25_000 },
  )

  // Swarm B (older, still within window): 1 waiting, 1 idle, 1 finished
  makeBrainConversation(
    dir,
    coordB,
    [
      { type: 'USER_INPUT', content: '/swarm docs', created_at: '2026-12-06T09:30:00Z' },
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-06T09:31:00Z',
        tool_calls: [
          { name: 'swarm', args: { action: '"title"', title: '"Beta Docs"' } },
          { name: 'post_message', args: { text: '"Beta docs kickoff"' } },
          { name: 'swarm', args: { action: '"kill"', name: '"retired-bot"' } },
        ],
      },
    ],
    { mtimeMs: now - 60_000 },
  )
  makeBrainConversation(
    dir,
    'b1111111-0000-0000-0000-000000000001',
    [
      { type: 'USER_INPUT', content: '[swarm] new board message' },
      { type: 'USER_INPUT', content: `sender=${coordB} for @writer: write` },
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-06T09:59:00Z',
        tool_calls: [
          { name: 'post_message', args: { text: '"Draft ready for review"' } },
          { name: 'swarm_wait', args: {} },
        ],
      },
    ],
    { mtimeMs: now - 50_000 },
  )
  makeBrainConversation(
    dir,
    'b2222222-0000-0000-0000-000000000002',
    [
      { type: 'USER_INPUT', content: '[swarm] new board message' },
      { type: 'USER_INPUT', content: `sender=${coordB} for @linter: lint` },
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-06T09:52:00Z',
        tool_calls: [{ name: 'edit_file', args: { Path: '"/repo/docs/README.md"' } }],
      },
    ],
    { mtimeMs: now - 240_000 },
  )
  makeBrainConversation(
    dir,
    'b3333333-0000-0000-0000-000000000003',
    [
      { type: 'USER_INPUT', content: '[swarm] new board message' },
      { type: 'USER_INPUT', content: `sender=${coordB} for @retired-bot: cleanup` },
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-06T09:51:00Z',
        content: 'Cleanup completed',
      },
    ],
    { mtimeMs: now - 260_000 },
  )

  return { coordA, coordB }
}

test('unquoteSwarmArg and formatSwarmAge handle quoted strings and time ranges', () => {
  assert.equal(unquoteSwarmArg('"hello world"'), 'hello world')
  assert.equal(unquoteSwarmArg('"line1\\nline2"'), 'line1\nline2')
  assert.equal(unquoteSwarmArg('plain'), 'plain')
  assert.equal(formatSwarmAge(0), '0s ago')
  assert.equal(formatSwarmAge(42_000), '42s ago')
  assert.equal(formatSwarmAge(125_000), '2m5s ago')
  assert.equal(formatSwarmAge(3_660_000), '1h1m ago')
})

test('parseSwarmSubcommand parses status/board, --all, --json, and window minutes while ignoring task prompts', () => {
  assert.deepEqual(parseSwarmSubcommand('status'), { mode: 'status', all: false, json: false })
  assert.deepEqual(parseSwarmSubcommand('status --all 60'), {
    mode: 'status',
    all: true,
    json: false,
    windowMinutes: 60,
  })
  assert.deepEqual(parseSwarmSubcommand('status --json'), {
    mode: 'status',
    all: false,
    json: true,
  })
  assert.deepEqual(parseSwarmSubcommand('board 30'), {
    mode: 'board',
    all: false,
    json: false,
    windowMinutes: 30,
  })
  assert.deepEqual(parseSwarmSubcommand('status 45 --json --all'), {
    mode: 'status',
    all: true,
    json: true,
    windowMinutes: 45,
  })
  assert.deepEqual(parseSwarmSubcommand('board --all --json 15'), {
    mode: 'board',
    all: true,
    json: true,
    windowMinutes: 15,
  })
  assert.equal(parseSwarmSubcommand(''), null)
  assert.equal(parseSwarmSubcommand('split tests --all'), null)
  assert.equal(parseSwarmSubcommand('status of deployment'), null)
  assert.equal(parseSwarmSubcommand('status 10 20'), null)
})

test('readSwarmStatus reports empty state cleanly when no active workers exist', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-swarm-empty-'))
  try {
    const res = readSwarmStatus({ homes: [dir], windowMinutes: 30, mode: 'status' })
    assert.equal(res.ok, true)
    assert.match(res.text, /No active Antigravity swarm workers found in the last 30m/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readSwarmStatus parses coordinator title, summary counters, worker roster names, badges, steps, live action, and board posts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-swarm-live-'))
  const now = Date.UTC(2026, 11, 6, 10, 0, 0)
  const coordId = 'd66bddaa-1111-2222-3333-444455556666'
  try {
    makeBrainConversation(
      dir,
      coordId,
      [
        { type: 'USER_INPUT', content: '/swarm build app', created_at: '2026-12-06T09:40:00Z' },
        {
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-06T09:41:00Z',
          tool_calls: [
            { name: 'swarm', args: { action: '"title"', title: '"Release Pipeline Refactor"' } },
            { name: 'post_message', args: { text: '"Kickoff: @tv-experience and @verifier please begin."' } },
          ],
        },
        {
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-06T09:58:00Z',
          tool_calls: [
            { name: 'swarm', args: { action: '"kill"', name: '"server-sync"' } },
          ],
        },
      ],
      { mtimeMs: now - 15_000 },
    )

    makeBrainConversation(
      dir,
      '49aece21-aaaa-bbbb-cccc-111111111111',
      [
        { type: 'USER_INPUT', content: '[swarm] new board message' },
        { type: 'USER_INPUT', content: `sender=${coordId} truncated...` },
        {
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-06T09:45:00Z',
          tool_calls: [
            {
              name: 'update_steps',
              args: {
                steps: JSON.stringify([
                  { title: 'Audit routes', status: 'done' },
                  { title: 'Rebuild TV bundle', status: 'in_progress' },
                  { title: 'Run smoke checks', status: 'pending' },
                ]),
              },
            },
            { name: 'swarm_wait', args: {} },
          ],
        },
        { type: 'USER_INPUT', content: '[swarm] new board message from coordinator' },
        {
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-06T09:59:30Z',
          tool_calls: [
            { name: 'run_command', args: { toolSummary: '"Rebuild TV bundle"' } },
          ],
        },
      ],
      {
        fullLines: [
          { type: 'USER_INPUT', content: '[swarm] new board message' },
          { type: 'USER_INPUT', content: `sender=${coordId} assignment for @tv-experience: own TV UI` },
        ],
        mtimeMs: now - 10_000,
      },
    )

    makeBrainConversation(
      dir,
      'ca8a1059-aaaa-bbbb-cccc-222222222222',
      [
        { type: 'USER_INPUT', content: '[swarm] new board message' },
        { type: 'USER_INPUT', content: `sender=${coordId} You are \`verifier\` on this swarm` },
        {
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-06T09:56:00Z',
          tool_calls: [
            { name: 'post_message', args: { text: '"[done] All 42 integration tests green."' } },
            { name: 'swarm_wait', args: {} },
          ],
        },
      ],
      { mtimeMs: now - 40_000 },
    )

    makeBrainConversation(
      dir,
      'd450ef77-aaaa-bbbb-cccc-333333333333',
      [
        { type: 'USER_INPUT', content: '[swarm] new board message' },
        { type: 'USER_INPUT', content: `sender=${coordId} for @server-sync: sync backend` },
        {
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-06T09:52:00Z',
          tool_calls: [
            { name: 'edit_file', args: { Path: '"/repo/src/sync.ts"' } },
          ],
        },
      ],
      { mtimeMs: now - 300_000 },
    )

    makeBrainConversation(
      dir,
      'old99999-aaaa-bbbb-cccc-444444444444',
      [
        { type: 'USER_INPUT', content: '[swarm] new board message' },
        { type: 'USER_INPUT', content: `sender=${coordId} for @stale-worker: old` },
      ],
      { mtimeMs: now - 45 * 60_000 },
    )

    const status = readSwarmStatus({ homes: [dir], now: () => now, windowMinutes: 15, mode: 'status' })
    assert.equal(status.ok, true)
    assert.match(status.text, /Swarm: Release Pipeline Refactor/)
    assert.match(status.text, /Workers \(3: 1 working · 1 done · 1 finished\):/)
    assert.match(status.text, /@tv-experience \[WORKING/)
    assert.match(status.text, /Steps: 1\/3 done · Rebuild TV bundle/)
    assert.match(status.text, /Now: Running: Rebuild TV bundle/)
    assert.match(status.text, /@verifier \[DONE \(waiting\)/)
    assert.match(status.text, /@server-sync \[FINISHED/)
    assert.doesNotMatch(status.text, /@stale-worker/)
    assert.match(status.text, /Board \(2 posts/)
    assert.match(status.text, /coordinator: Kickoff/)
    assert.match(status.text, /@verifier: \[done\] All 42 integration tests green/)

    const board = readSwarmStatus({ homes: [dir], now: () => now, windowMinutes: 15, mode: 'board' })
    assert.equal(board.ok, true)
    assert.match(board.text, /Swarm: Release Pipeline Refactor/)
    assert.doesNotMatch(board.text, /Workers \(/)
    assert.match(board.text, /Board \(2 posts/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('collectSwarmSnapshots returns typed snapshots with status counts, workers, posts, and latest activity for concurrent swarms', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-swarm-snap-'))
  const now = Date.UTC(2026, 11, 6, 10, 0, 0)
  try {
    assert.deepEqual(collectSwarmSnapshots({ homes: [dir], now: () => now, windowMinutes: 30 }), [])

    const { coordA, coordB } = seedConcurrentSwarms(dir, now)
    const snapshots = collectSwarmSnapshots({ homes: [dir], now: () => now, windowMinutes: 30 })
    assert.equal(snapshots.length, 2)

    const [first, second] = snapshots
    assert.equal(first!.id, coordA)
    assert.equal(first!.title, 'Alpha Release')
    assert.deepEqual(first!.counts, { total: 2, working: 1, waiting: 0, done: 1, idle: 0, finished: 0 })
    assert.equal(first!.workers.length, 2)
    assert.equal(first!.workers[0]!.name, 'builder')
    assert.equal(first!.workers[0]!.status, 'working')
    assert.equal(first!.workers[1]!.name, 'qa')
    assert.equal(first!.workers[1]!.status, 'done')
    assert.equal(first!.posts.length, 2)
    assert.equal(first!.posts[0]!.who, 'coordinator')
    assert.equal(first!.posts[1]!.who, '@qa')
    assert.equal(first!.latestActivityMs, now - 10_000)
    assert.equal(first!.latestActivityAt, new Date(now - 10_000).toISOString())

    assert.equal(second!.id, coordB)
    assert.equal(second!.title, 'Beta Docs')
    assert.deepEqual(second!.counts, { total: 3, working: 0, waiting: 1, done: 0, idle: 1, finished: 1 })
    assert.equal(second!.workers.length, 3)
    assert.equal(second!.latestActivityMs, now - 50_000)

    const latestOnly = collectSwarmSnapshots({ homes: [dir], now: () => now, windowMinutes: 30, all: false })
    assert.equal(latestOnly.length, 1)
    assert.equal(latestOnly[0]!.id, coordA)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readSwarmStatus supports --all with 2 concurrent coordinators while defaulting to the most recently active swarm', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-swarm-all-'))
  const now = Date.UTC(2026, 11, 6, 10, 0, 0)
  try {
    seedConcurrentSwarms(dir, now)

    const single = readSwarmStatus({ homes: [dir], now: () => now, windowMinutes: 30, mode: 'status' })
    assert.equal(single.ok, true)
    assert.match(single.text, /Swarm: Alpha Release/)
    assert.match(single.text, /Workers \(2: 1 working · 1 done\):/)
    assert.doesNotMatch(single.text, /Swarm: Beta Docs/)

    const allStatus = readSwarmStatus({ homes: [dir], now: () => now, windowMinutes: 30, mode: 'status', all: true })
    assert.equal(allStatus.ok, true)
    assert.match(allStatus.text, /Active swarms \(2, last 30m\):/)
    assert.match(allStatus.text, /Swarm: Alpha Release/)
    assert.match(allStatus.text, /Workers \(2: 1 working · 1 done\):/)
    assert.match(allStatus.text, /Swarm: Beta Docs/)
    assert.match(allStatus.text, /Workers \(3: 1 waiting · 1 idle · 1 finished\):/)

    const allBoard = readSwarmStatus({ homes: [dir], now: () => now, windowMinutes: 30, mode: 'board', all: true })
    assert.equal(allBoard.ok, true)
    assert.match(allBoard.text, /Swarm: Alpha Release/)
    assert.match(allBoard.text, /Swarm: Beta Docs/)
    assert.doesNotMatch(allBoard.text, /Workers \(/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readSwarmStatus supports --json structured output for empty, single, and --all swarms', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-swarm-json-'))
  const now = Date.UTC(2026, 11, 6, 10, 0, 0)
  try {
    const emptyRes = readSwarmStatus({ homes: [dir], now: () => now, windowMinutes: 30, json: true })
    assert.equal(emptyRes.ok, true)
    const emptyJson = JSON.parse(emptyRes.text) as {
      ok: boolean
      windowMinutes: number
      all: boolean
      mode: string
      generatedAt: string
      swarms: unknown[]
    }
    assert.equal(emptyJson.ok, true)
    assert.equal(emptyJson.windowMinutes, 30)
    assert.equal(emptyJson.all, false)
    assert.equal(emptyJson.mode, 'status')
    assert.equal(emptyJson.generatedAt, new Date(now).toISOString())
    assert.deepEqual(emptyJson.swarms, [])

    const { coordA, coordB } = seedConcurrentSwarms(dir, now)
    const singleRes = readSwarmStatus({ homes: [dir], now: () => now, windowMinutes: 30, json: true })
    assert.equal(singleRes.ok, true)
    const singleJson = JSON.parse(singleRes.text) as { swarms: Array<{ id: string; title: string; counts: Record<string, number> }> }
    assert.equal(singleJson.swarms.length, 1)
    assert.equal(singleJson.swarms[0]!.id, coordA)
    assert.equal(singleJson.swarms[0]!.title, 'Alpha Release')
    assert.equal(singleJson.swarms[0]!.counts.working, 1)
    assert.equal(singleJson.swarms[0]!.counts.done, 1)

    const allRes = readSwarmStatus({ homes: [dir], now: () => now, windowMinutes: 30, all: true, json: true })
    assert.equal(allRes.ok, true)
    const allJson = JSON.parse(allRes.text) as { all: boolean; swarms: Array<{ id: string; title: string }> }
    assert.equal(allJson.all, true)
    assert.equal(allJson.swarms.length, 2)
    assert.equal(allJson.swarms[0]!.id, coordA)
    assert.equal(allJson.swarms[1]!.id, coordB)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('dispatchCommand routes /agy swarm with --json, status --all, board, and rejects unknown flags', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-swarm-cmd-'))
  const now = Date.now() + 20_000
  const fakeDeps = makeFakeDeps(dir)
  try {
    seedConcurrentSwarms(dir, now)

    const boardRes = await dispatchCommand(fakeDeps, {
      sub: 'swarm',
      arg: 'board',
      parts: ['swarm', 'board', '5'],
      raw: '/agy swarm board 5',
    })
    assert.equal(boardRes.kind, 'success')
    assert.match(boardRes.text ?? '', /Swarm: Alpha Release/)
    assert.match(boardRes.text ?? '', /Board \(/)

    const jsonRes = await dispatchCommand(fakeDeps, {
      sub: 'swarm',
      arg: '--json',
      parts: ['swarm', '--json'],
      raw: '/agy swarm --json',
    })
    assert.equal(jsonRes.kind, 'success')
    const parsed = JSON.parse(jsonRes.text ?? '') as { ok: boolean; swarms: Array<{ title: string }> }
    assert.equal(parsed.ok, true)
    assert.equal(parsed.swarms[0]?.title, 'Alpha Release')

    const allRes = await dispatchCommand(fakeDeps, {
      sub: 'swarm',
      arg: 'status',
      parts: ['swarm', 'status', '--all'],
      raw: '/agy swarm status --all',
    })
    assert.equal(allRes.kind, 'success')
    assert.match(allRes.text ?? '', /Swarm: Alpha Release/)
    assert.match(allRes.text ?? '', /Swarm: Beta Docs/)

    const badRes = await dispatchCommand(fakeDeps, {
      sub: 'swarm',
      arg: 'bogus',
      parts: ['swarm', 'bogus'],
      raw: '/agy swarm bogus',
    })
    assert.equal(badRes.kind, 'error')
    assert.match(badRes.text ?? '', /Usage: \/agy swarm/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('/aswarm status --all 60, /aswarm status --json, and /aswarm board 30 execute read-only with flags applied', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-aswarm-flags-'))
  const now = Date.now() + 20_000
  let followupCalls = 0
  try {
    seedConcurrentSwarms(dir, now)
    const defs = agySlashCommandDefinitions({
      deps: () => makeFakeDeps(dir),
      armForcedPlan: () => {},
    })
    const aswarm = defs.find((d) => d.name === 'aswarm')!
    const agent = {
      id: 'sess-aswarm-v2',
      options: { provider: PROVIDER_ID },
      followup: () => { followupCalls++ },
    }

    const allRes = await aswarm.handler({
      commandId: 'c-asw-all' as never,
      agent: agent as never,
      rawInput: 'status --all 60',
      attachments: [],
      signal: new AbortController().signal,
    })
    assert.equal(allRes.kind, 'success')
    assert.match(allRes.text ?? '', /Swarm: Alpha Release/)
    assert.match(allRes.text ?? '', /Swarm: Beta Docs/)

    const jsonRes = await aswarm.handler({
      commandId: 'c-asw-json' as never,
      agent: agent as never,
      rawInput: 'status --json',
      attachments: [],
      signal: new AbortController().signal,
    })
    assert.equal(jsonRes.kind, 'success')
    const parsed = JSON.parse(jsonRes.text ?? '') as { ok: boolean; swarms: Array<{ title: string }> }
    assert.equal(parsed.ok, true)
    assert.equal(parsed.swarms[0]?.title, 'Alpha Release')

    const boardRes = await aswarm.handler({
      commandId: 'c-asw-board' as never,
      agent: agent as never,
      rawInput: 'board 30',
      attachments: [],
      signal: new AbortController().signal,
    })
    assert.equal(boardRes.kind, 'success')
    assert.match(boardRes.text ?? '', /Board \(/)
    assert.equal(followupCalls, 0, 'read-only /aswarm subcommands must never call agent.followup')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readSwarmStatus handles WAITING, IDLE, write_file, and ignores non-swarm conversations safely', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-swarm-edge-'))
  const now = Date.UTC(2026, 11, 6, 12, 0, 0)
  const coordId = 'eeee1111-1111-2222-3333-444455556666'
  try {
    makeBrainConversation(
      dir,
      '1111aaaa-0000-0000-0000-000000000001',
      [
        { type: 'USER_INPUT', content: '[swarm] new board message' },
        { type: 'USER_INPUT', content: `sender=${coordId} for @planner: plan` },
        {
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-06T11:59:00Z',
          content: 'Waiting on review feedback',
          tool_calls: [
            { name: 'write_file', args: { Path: '"/repo/docs/PLAN.md"' } },
            { name: 'swarm_wait', args: {} },
          ],
        },
      ],
      { mtimeMs: now - 20_000 },
    )
    makeBrainConversation(
      dir,
      '2222bbbb-0000-0000-0000-000000000002',
      [
        { type: 'USER_INPUT', content: '[swarm] new board message' },
        { type: 'USER_INPUT', content: `sender=${coordId} for @idle-worker: quiet` },
        {
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-06T11:50:00Z',
          tool_calls: [
            { name: 'write_file', args: { Path: '"/repo/src/new.ts"' } },
          ],
        },
      ],
      { mtimeMs: now - 300_000 },
    )
    makeBrainConversation(
      dir,
      '3333cccc-0000-0000-0000-000000000003',
      [
        { type: 'USER_INPUT', content: 'ordinary user chat' },
        { type: 'PLANNER_RESPONSE', content: 'hello' },
      ],
      { mtimeMs: now - 5_000 },
    )

    const res = readSwarmStatus({ homes: [dir], now: () => now, windowMinutes: 30, mode: 'status' })
    assert.equal(res.ok, true)
    assert.match(res.text, /Workers \(2: 1 waiting · 1 idle\):/)
    assert.match(res.text, /@planner \[WAITING/)
    assert.match(res.text, /@idle-worker \[IDLE/)
    assert.match(res.text, /Last: Writing new\.ts/)
    assert.doesNotMatch(res.text, /3333cccc/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
