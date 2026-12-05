import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { defaultConfig } from '../../src/common/types.ts'
import { dispatchCommand } from '../../src/host/commands/registry.ts'
import type { CommandDeps } from '../../src/host/commands/shared.ts'
import { formatSwarmAge, readSwarmStatus, unquoteSwarmArg } from '../../src/host/commands/swarm-status.ts'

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

test('unquoteSwarmArg and formatSwarmAge handle quoted strings and time ranges', () => {
  assert.equal(unquoteSwarmArg('"hello world"'), 'hello world')
  assert.equal(unquoteSwarmArg('"line1\\nline2"'), 'line1\nline2')
  assert.equal(unquoteSwarmArg('plain'), 'plain')
  assert.equal(formatSwarmAge(0), '0s ago')
  assert.equal(formatSwarmAge(42_000), '42s ago')
  assert.equal(formatSwarmAge(125_000), '2m5s ago')
  assert.equal(formatSwarmAge(3_660_000), '1h1m ago')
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

test('readSwarmStatus parses coordinator title, worker roster names, badges, steps, live action, and board posts', () => {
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
    assert.match(status.text, /Workers \(3\):/)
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

test('dispatchCommand routes /agy swarm and /agy swarm board cleanly without interrupting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-swarm-cmd-'))
  const fakeDeps = {
    cfg: () => defaultConfig(),
    bin: () => null,
    version: () => null,
    auth: () => null,
    catalog: () => ({} as never),
    store: () => ({} as never),
    lastRun: () => null,
    setOverride: () => {},
    runDoctor: async () => '',
    pool: () => ({ getAccounts: () => [{ id: 'acc1', dir }] } as never),
  } as unknown as CommandDeps
  try {
    const res = await dispatchCommand(fakeDeps, {
      sub: 'swarm',
      arg: 'board',
      parts: ['swarm', 'board', '5'],
      raw: '/agy swarm board 5',
    })
    assert.equal(res.kind, 'success')
    assert.match(res.text ?? '', /Swarm:|No active Antigravity swarm workers/)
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
    assert.match(res.text, /@planner \[WAITING/)
    assert.match(res.text, /@idle-worker \[IDLE/)
    assert.match(res.text, /Last: Writing new\.ts/)
    assert.doesNotMatch(res.text, /3333cccc/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
