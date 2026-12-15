// Regression tests for the double session/cancel + SIGTERM bug when a turn
// calls `schedule(DurationSeconds=...)` while background `run_command` tasks
// from an earlier (or current) turn are alive, and for normal
// `_agyScheduleRelease` triggering `retirePoisonedProc` -> `killTree`.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'

import { defaultConfig } from '../../../src/common/types.ts'
import type { ManagedAccount } from '../../../src/common/pool-types.ts'
import { AcpProcess } from '../../../src/features/acp/client.ts'
import { AcpSessionPool } from '../../../src/features/acp/pool.ts'
import { runAcpAttempt } from '../../../src/features/acp/run-attempt.ts'
import { runAcpTurn, type AcpTurnHost } from '../../../src/features/acp/turn.ts'
import { extractAttemptBackgroundSignals } from '../../../src/features/background/schedule-parse.ts'
import { RunRecording } from '../../../src/host/recording.ts'
import { RunRegistry } from '../../../src/host/run-registry.ts'
import { SessionStore } from '../../../src/host/sessions.ts'
import type { AttemptDeps, AttemptInput, AttemptSlot } from '../../../src/provider/attempt.ts'
import { setAgyDbDir } from '../../../src/runtime/agy/db/paths.ts'
import type { ProcessRow } from '../../../src/runtime/agy/process-table.ts'

const ORIG_DB_DIR = join(homedir(), '.gemini', 'antigravity-cli', 'conversations')

function makeBrain(convId: string): { root: string; brain: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'agy-sched-bg-'))
  setAgyDbDir(join(root, 'conversations'))
  const brain = join(root, 'brain', convId)
  mkdirSync(join(brain, '.system_generated', 'messages'), { recursive: true })
  mkdirSync(join(brain, '.system_generated', 'tasks'), { recursive: true })
  mkdirSync(join(brain, '.system_generated', 'subagents'), { recursive: true })
  return {
    root,
    brain,
    cleanup: () => {
      rmSync(root, { recursive: true, force: true })
      setAgyDbDir(ORIG_DB_DIR)
    },
  }
}

function makeDeps(store: SessionStore): AttemptDeps {
  return {
    acquire: async () => () => {},
    runs: new RunRegistry(),
    store,
    clearInFlightPrompt: () => {},
    registerActiveRun: () => {},
    unregisterActiveRun: () => {},
    isSuperseded: () => false,
    noteNetworkFailure: () => 0,
    clearNetworkStreak: () => {},
    dropFailoverBudget: () => {},
    clearRateLimitFailover: () => {},
    sharesSingleEgress: () => false,
    lastAccountSpawnTime: new Map(),
    minSpawnIntervalMs: 0,
  }
}

function makeSlot(): AttemptSlot {
  return {
    armHandoff: () => ({ onFirstEvent: () => {}, dispose: () => {}, released: () => false, timedOut: () => false }),
    releaseOnce: () => {},
  }
}

function makeInput(root: string, account: ManagedAccount, over: Partial<AttemptInput> = {}): AttemptInput {
  return {
    cfg: { ...defaultConfig(), transport: 'acp', permissionMode: 'skip', backgroundWakeup: true, scheduleReleaseSeconds: 1 },
    bin: 'agy',
    permissionMode: 'skip',
    sessionKey: 'dsh-sched-bg',
    sessionAccountKey: 'dsh-sched-bg:acc_1',
    isAux: false,
    account,
    prompt: 'hi',
    model: 'gemini-4-neon',
    activeModel: 'gemini-4-neon',
    effort: '',
    addDirs: [],
    persistBinding: false,
    binding: undefined,
    messages: [],
    newlySentImageIds: [],
    family: 'google',
    sandbox: false,
    agent: '',
    workspaceRoot: root,
    signal: undefined,
    agyOnEvent: undefined,
    ...over,
  }
}

async function waitSettled(rec: { isSettled?: boolean }, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (rec.isSettled !== true && Date.now() < deadline) await new Promise((r) => setTimeout(r, 15))
  assert.equal(rec.isSettled, true, 'recording should settle before timeout')
}

function createFakeAcpBin(dir: string): string {
  const scriptPath = join(dir, 'mock-acp-sched.mjs')
  writeFileSync(
    scriptPath,
    `import { createInterface } from 'node:readline'
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
let pendingPromptId = null
let cancelCount = 0
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') { send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }); return }
  if (msg.method === 'session/new') { send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sid-real-1' } }); return }
  if (msg.method === 'session/set_mode' || msg.method === 'session/set_config_option' || msg.method === 'session/set_model') {
    send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }); return
  }
  if (msg.method === 'session/cancel') {
    cancelCount += 1
    process.stderr.write('CANCEL_COUNT=' + cancelCount + '\\n')
    // Simulate real agy: ForceStopCascadeTree takes ~220ms before answering session/prompt.
    const id = pendingPromptId
    pendingPromptId = null
    if (id !== null) {
      setTimeout(() => send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } }), 220)
    }
    return
  }
  if (msg.method === 'session/prompt') {
    const sid = msg.params.sessionId
    const text = msg.params.prompt?.[0]?.text ?? ''
    if (text.includes('park-schedule')) {
      pendingPromptId = msg.id
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-sched', name: 'schedule', status: 'in_progress', rawInput: { DurationSeconds: 600, Prompt: 'poll' } } } })
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-sched', status: 'completed' } } })
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Scheduled check.' } } } })
      return
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Turn ok (cancels=' + cancelCount + ')' } } } })
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
  }
})
`,
    'utf8',
  )
  if (process.platform !== 'win32') chmodSync(scriptPath, 0o755)
  return scriptPath
}

describe('Layer 1: background run_command handoff detection across turns', () => {
  test('extractAttemptBackgroundSignals recognizes non-IsDaemon run_command async handoffs without false-positiving on exited commands', () => {
    const cases: Array<{ label: string; output: string; args?: Record<string, unknown>; wantDetached: boolean; wantTaskId?: string }> = [
      {
        label: 'standard agy background task handoff',
        output: 'Tool is running as a background task with task id: conv-1/task-26\nTask logs are available at: file:///tmp/task-26.log',
        args: { CommandLine: 'python3 train.py', WaitMsBeforeAsync: 500 },
        wantDetached: true,
        wantTaskId: 'task-26',
      },
      {
        label: 'command running in the background phrasing',
        output: 'Command is running in the background with task id: conv-1/task-31',
        args: { CommandLine: 'npm run build', WaitMsBeforeAsync: 5000 },
        wantDetached: true,
        wantTaskId: 'task-31',
      },
      {
        label: 'Running in background phrasing',
        output: 'Running in background (task-32)',
        args: { CommandLine: 'pytest -q', WaitMsBeforeAsync: 500 },
        wantDetached: true,
        wantTaskId: 'task-32',
      },
      {
        label: 'WaitMsBeforeAsync continues running in the background phrasing',
        output: 'Command did not finish within 500ms and continues running in the background. Task ID: conv-1/task-33',
        args: { CommandLine: 'cargo test', WaitMsBeforeAsync: 500 },
        wantDetached: true,
        wantTaskId: 'task-33',
      },
      {
        label: 'bgTaskId argument on completed tool',
        output: 'ok',
        args: { CommandLine: 'sleep 60', bgTaskId: 'task-34' },
        wantDetached: true,
        wantTaskId: 'task-34',
      },
      {
        label: 'synchronous command that exited cleanly must NOT be mistaken for background handoff',
        output: 'Command exited with code 0.\n\nCommand output:\nRunning in background',
        args: { CommandLine: 'echo "Running in background"' },
        wantDetached: false,
      },
    ]

    for (const c of cases) {
      const rec = new RunRecording()
      rec.append({
        kind: 'step',
        stepKey: 'tc-1',
        stepKind: 'tool',
        state: 'DONE',
        rawStatus: 'completed',
        text: c.output,
        tool: { name: 'run_command', args: c.args ?? { CommandLine: 'cmd' }, output: c.output },
      })
      const sig = extractAttemptBackgroundSignals(rec)
      if (c.wantDetached) {
        assert.equal(sig.backgroundTools.length, 1, c.label)
        assert.equal(sig.backgroundTools[0]?.detached, true, c.label)
        if (c.wantTaskId) assert.equal(sig.backgroundTools[0]?.taskId, c.wantTaskId, c.label)
      } else {
        assert.equal(sig.backgroundTools.length, 0, c.label)
      }
    }
  })

  test('ActiveWorkGuard tracks still-live (ACTIVE/in_progress) run_command across turns and clears once brain task completes', () => {
    const { brain, cleanup } = makeBrain('sid-live-cmd')
    const pool = new AcpSessionPool({ bin: () => 'agy', cfg: () => defaultConfig(), strays: null })
    try {
      // Turn 1: run_command went async and stayed ACTIVE (no taskId in ACP text),
      // while agy wrote tasks/task-55.log on disk.
      writeFileSync(join(brain, '.system_generated', 'tasks', 'task-55.log'), 'starting training...\n')
      const rec = new RunRecording()
      rec.append({
        kind: 'step',
        stepKey: 'tc-live-1',
        stepKind: 'tool',
        state: 'ACTIVE',
        rawStatus: 'in_progress',
        text: '',
        tool: { name: 'run_command', args: { CommandLine: 'python3 train.py', WaitMsBeforeAsync: 500 } },
      })
      pool.noteAttemptSettled('sid-live-cmd', 'dsh-live', rec)
      assert.equal(pool.isSessionProtected('sid-live-cmd'), true, 'still-live background run_command must protect session')

      // Once task-55 completes in brain, protection drops cleanly.
      writeFileSync(
        join(brain, '.system_generated', 'messages', 'done-55.json'),
        JSON.stringify({ id: 'd55', sender: 'sid-live-cmd/task-55', content: 'Task id "sid-live-cmd/task-55" finished with result: Command exited with code 0.' }),
      )
      assert.equal(pool.isSessionProtected('sid-live-cmd'), false, 'session protection releases after task-55 completes')
    } finally {
      pool.dispose()
      cleanup()
    }
  })

  test('turn 1 background run_command (still-live without brainDir) + turn 2 schedule does NOT cancel or retire ACP', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-turn2-bg-'))
    const store = new SessionStore(join(root, 'sessions.json'))
    const account: ManagedAccount = { id: 'acc_1', alias: 'primary', email: 'a@example.com', dir: join(root, 'iso'), enabled: true, createdAt: 1, cooldowns: {}, quotas: {} }
    let turnNum = 0
    const cancelled: string[] = []
    let closed = false
    let alive = true
    const listeners = new Map<string, Set<(u: Record<string, unknown>) => void>>()
    let resolveTurn2!: (r: Record<string, unknown>) => void

    const proc = Object.assign(new EventEmitter(), {
      pid: 9101,
      logFilePath: null,
      isAlive: () => alive,
      isBusy: false,
      hasActivePrompt: () => false,
      hasPendingPromptFor: () => false,
      hasOpenSession: (s: string) => s === 'sid-bg-t2',
      sessionCount: 1,
      lastUsedAt: Date.now(),
      advertisedCommands: [],
      stderrOffset: () => 0,
      readStderrSince: () => '',
      supportsImageBlocks: false,
      openSession: async () => ({ sessionId: 'sid-bg-t2', status: turnNum === 0 ? ('created' as const) : ('cached' as const), resumeFailed: false }),
      cancelSession: (sid: string) => { cancelled.push(sid) },
      closeSession: async () => {},
      close: () => { closed = true; alive = false },
      subscribeSession: (sid: string, fn: (u: Record<string, unknown>) => void) => {
        let s = listeners.get(sid)
        if (!s) { s = new Set(); listeners.set(sid, s) }
        s.add(fn)
        return () => { s?.delete(fn) }
      },
      request: (_method: string) => new Promise<Record<string, unknown>>((resolve) => { resolveTurn2 = resolve }),
      prompt: async (opts: Parameters<typeof runAcpTurn>[1]) => {
        turnNum += 1
        if (turnNum === 1) {
          // Turn 1 starts a non-IsDaemon run_command that stays in_progress when the turn finishes.
          opts.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'tc-bg-1', name: 'run_command', status: 'in_progress', rawInput: { CommandLine: 'python3 train.py', WaitMsBeforeAsync: 500 } })
          opts.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Started training in background.' } })
          return { stopReason: 'end_turn' }
        }
        // Turn 2 runs through real runAcpTurn with a short scheduleReleaseMs and calls schedule(DurationSeconds=600).
        const host: AcpTurnHost = {
          subscribeSession: (sid, fn) => proc.subscribeSession(sid, fn),
          request: (m, p, t) => proc.request(m),
          cancelSession: (sid) => proc.cancelSession(sid),
        }
        const p = runAcpTurn(host, { ...opts, scheduleReleaseMs: 40 })
        setTimeout(() => {
          for (const fn of [...(listeners.get(opts.sessionId) ?? [])]) {
            fn({ sessionUpdate: 'tool_call', toolCallId: 'tc-s2', name: 'schedule', status: 'in_progress', rawInput: { DurationSeconds: 600, Prompt: 'check training' } })
            fn({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-s2', status: 'completed' })
            fn({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Will check in 10 minutes.' } })
          }
        }, 5)
        // Wait well past scheduleReleaseMs (40ms) to prove armScheduleRelease does NOT fire.
        setTimeout(() => resolveTurn2({ stopReason: 'end_turn' }), 150)
        return await p
      },
    })

    const pool = new AcpSessionPool({
      bin: () => 'agy',
      cfg: () => ({ ...defaultConfig(), transport: 'acp', backgroundWakeup: true, scheduleReleaseSeconds: 1 }),
      strays: null,
      createProcess: () => proc as unknown as AcpProcess,
    })

    try {
      const rec1 = await runAcpAttempt(pool, makeDeps(store), makeInput(root, account, { prompt: 'start training' }), makeSlot())
      assert.ok(rec1)
      await waitSettled(rec1)

      const rec2 = await runAcpAttempt(pool, makeDeps(store), makeInput(root, account, { prompt: 'check later' }), makeSlot())
      assert.ok(rec2)
      await waitSettled(rec2)

      assert.deepEqual(cancelled, [], 'turn 2 schedule must NOT cancel session while turn 1 background task is alive')
      assert.equal(closed, false, 'ACP process must NOT be killed or retired')
      assert.equal(pool.status().activeProcesses, 1)
    } finally {
      pool.dispose()
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('live non-MCP worker child detected via async process table blocks armScheduleRelease without calling sync list()', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-worker-sched-'))
    const store = new SessionStore(join(root, 'sessions.json'))
    const account: ManagedAccount = { id: 'acc_1', alias: 'primary', email: 'a@example.com', dir: join(root, 'iso'), enabled: true, createdAt: 1, cooldowns: {}, quotas: {} }
    const cancelled: string[] = []
    let alive = true
    const listeners = new Map<string, Set<(u: Record<string, unknown>) => void>>()
    let resolvePrompt!: (r: Record<string, unknown>) => void
    const rows: ProcessRow[] = [
      { pid: 9200, parentPid: process.pid, startedAtMs: 1, commandLine: 'agy acp' },
      { pid: 9201, parentPid: 9200, startedAtMs: 1, commandLine: 'python3 colab_sync_worker.py' },
    ]

    const proc = Object.assign(new EventEmitter(), {
      pid: 9200,
      logFilePath: null,
      isAlive: () => alive,
      isBusy: false,
      hasActivePrompt: () => false,
      hasPendingPromptFor: () => false,
      hasOpenSession: (s: string) => s === 'sid-worker-only',
      sessionCount: 1,
      lastUsedAt: Date.now(),
      advertisedCommands: [],
      stderrOffset: () => 0,
      readStderrSince: () => '',
      supportsImageBlocks: false,
      openSession: async () => ({ sessionId: 'sid-worker-only', status: 'cached' as const, resumeFailed: false }),
      cancelSession: (sid: string) => { cancelled.push(sid) },
      closeSession: async () => {},
      close: () => { alive = false },
      subscribeSession: (sid: string, fn: (u: Record<string, unknown>) => void) => {
        let s = listeners.get(sid)
        if (!s) { s = new Set(); listeners.set(sid, s) }
        s.add(fn)
        return () => { s?.delete(fn) }
      },
      prompt: async (opts: Parameters<typeof runAcpTurn>[1]) => {
        const host: AcpTurnHost = {
          subscribeSession: (sid, fn) => proc.subscribeSession(sid, fn),
          request: () => new Promise<Record<string, unknown>>((resolve) => { resolvePrompt = resolve }),
          cancelSession: (sid) => proc.cancelSession(sid),
        }
        const p = runAcpTurn(host, { ...opts, scheduleReleaseMs: 40 })
        setTimeout(() => {
          for (const fn of [...(listeners.get(opts.sessionId) ?? [])]) {
            fn({ sessionUpdate: 'tool_call', toolCallId: 'tc-sw', name: 'schedule', status: 'in_progress', rawInput: { DurationSeconds: 300, Prompt: 'check' } })
            fn({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-sw', status: 'completed' })
            fn({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Waiting on worker.' } })
          }
        }, 5)
        setTimeout(() => resolvePrompt({ stopReason: 'end_turn' }), 160)
        return await p
      },
    })

    const pool = new AcpSessionPool({
      bin: () => 'agy',
      cfg: () => ({ ...defaultConfig(), transport: 'acp', backgroundWakeup: true, scheduleReleaseSeconds: 1 }),
      strays: {
        list: () => { throw new Error('must not call sync list when listAsync exists') },
        listAsync: async () => rows,
        kill: () => {},
      },
      createProcess: () => proc as unknown as AcpProcess,
    })

    try {
      const rec = await runAcpAttempt(pool, makeDeps(store), makeInput(root, account), makeSlot())
      assert.ok(rec)
      await waitSettled(rec)
      assert.deepEqual(cancelled, [], 'live worker child under agy acp must block armScheduleRelease')
      assert.equal(alive, true)
    } finally {
      pool.dispose()
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('same-turn in_progress run_command followed by agent_message_chunk and schedule must NOT release/cancel', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
    let listener: ((u: Record<string, unknown>) => void) | null = null
    let resolvePrompt!: (r: Record<string, unknown>) => void
    const cancelled: string[] = []
    const host: AcpTurnHost = {
      subscribeSession: (_sid, fn) => { listener = fn; return () => { listener = null } },
      request: () => new Promise<Record<string, unknown>>((r) => { resolvePrompt = r }),
      cancelSession: (sid) => { cancelled.push(sid) },
    }
    const pending = runAcpTurn(host, {
      sessionId: 'sess-same-turn',
      text: 'run build and schedule check',
      timeoutMs: 60_000,
      idleTimeoutMs: 60_000,
      scheduleReleaseMs: 5_000,
      onUpdate: () => {},
    })
    await Promise.resolve()
    listener!({ sessionUpdate: 'tool_call', toolCallId: 'tc-cmd', name: 'run_command', status: 'in_progress', rawInput: { CommandLine: 'npm run build', WaitMsBeforeAsync: 500 } })
    listener!({ sessionUpdate: 'tool_call', toolCallId: 'tc-s', name: 'schedule', status: 'in_progress', rawInput: { DurationSeconds: 120, Prompt: 'check' } })
    listener!({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-s', status: 'completed' })
    // Model speaks a status line while tc-cmd is still in_progress!
    listener!({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Build is running; checking in 2 minutes.' } })
    t.mock.timers.tick(30_000)
    assert.deepEqual(cancelled, [], 'agent_message_chunk must NOT wipe an open run_command and trigger scheduleRelease')
    resolvePrompt({ stopReason: 'end_turn' })
    assert.equal((await pending).stopReason, 'end_turn')
  })

  test('turn.ts detects background handoff inside update.content even when rawOutput.output is empty string', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
    let listener: ((u: Record<string, unknown>) => void) | null = null
    let resolvePrompt!: (r: Record<string, unknown>) => void
    const cancelled: string[] = []
    const host: AcpTurnHost = {
      subscribeSession: (_sid, fn) => { listener = fn; return () => { listener = null } },
      request: () => new Promise<Record<string, unknown>>((r) => { resolvePrompt = r }),
      cancelSession: (sid) => { cancelled.push(sid) },
    }
    const pending = runAcpTurn(host, {
      sessionId: 'sess-content-ro',
      text: 'start bg and schedule',
      timeoutMs: 60_000,
      idleTimeoutMs: 60_000,
      scheduleReleaseMs: 5_000,
      onUpdate: () => {},
    })
    await Promise.resolve()
    listener!({ sessionUpdate: 'tool_call', toolCallId: 'tc-cmd', name: 'run_command', status: 'in_progress', rawInput: { CommandLine: 'python3 job.py', WaitMsBeforeAsync: 500 } })
    listener!({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-cmd',
      status: 'completed',
      rawOutput: { output: '' },
      content: [{ type: 'content', content: { type: 'text', text: 'Tool is running as a background task with task id: sess-content-ro/task-8' } }],
    })
    listener!({ sessionUpdate: 'tool_call', toolCallId: 'tc-s', name: 'schedule', status: 'in_progress', rawInput: { DurationSeconds: 120, Prompt: 'check' } })
    listener!({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-s', status: 'completed' })
    listener!({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Started job.' } })
    t.mock.timers.tick(30_000)
    assert.deepEqual(cancelled, [], 'empty rawOutput.output must fall back to update.content for background handoff detection')
    resolvePrompt({ stopReason: 'end_turn' })
    assert.equal((await pending).stopReason, 'end_turn')
  })
})

describe('Layer 2: _agyScheduleRelease and retireProcess safety', () => {
  test('normal _agyScheduleRelease with a real AcpProcess sends exactly ONE session/cancel and keeps the process alive for reuse', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-sched-real-'))
    const bin = createFakeAcpBin(dir)
    const store = new SessionStore(join(dir, 'sessions.json'))
    const created: AcpProcess[] = []
    const pool = new AcpSessionPool({
      bin: () => bin,
      cfg: () => ({ ...defaultConfig(), transport: 'acp', permissionMode: 'skip', backgroundWakeup: true, scheduleReleaseSeconds: 1 }),
      strays: null,
      createProcess: (opts) => {
        const p = new AcpProcess({ ...opts, preemptAutoUpdate: false })
        created.push(p)
        return p
      },
    })

    try {
      // Turn 1: parks on one-shot schedule -> scheduleRelease fires after 1s.
      // Mock ACP takes 220ms to answer session/cancel, so proc.hasPendingPromptFor(sid)
      // is STILL true when retirePoisonedProc runs!
      const rec1 = await runAcpAttempt(
        pool,
        makeDeps(store),
        makeInput(dir, undefined as unknown as ManagedAccount, { account: undefined, bin, prompt: 'park-schedule', persistBinding: true }),
        makeSlot(),
      )
      assert.ok(rec1)
      await waitSettled(rec1)

      assert.equal(created.length, 1)
      const proc = created[0]!
      // Wait for mock ACP's 220ms cancel reply to land.
      await new Promise((r) => setTimeout(r, 300))

      assert.equal(proc.isAlive(), true, 'normal _agyScheduleRelease must NOT retire/SIGTERM the ACP process')
      assert.equal(pool.status().activeProcesses, 1, 'warm process stays in the active pool')
      assert.equal(pool.status().drainingProcesses, 0)
      assert.equal(proc.hasPendingPromptFor('sid-real-1'), false, 'pending prompt clears once cancel reply lands')
      const cancelLines = proc.stderr.match(/CANCEL_COUNT=\d+/g) ?? []
      assert.deepEqual(cancelLines, ['CANCEL_COUNT=1'], 'must send exactly ONE session/cancel, never a duplicate from retirePoisonedProc')

      // Turn 2: reuses the exact same warm ACP process!
      const rec2 = await runAcpAttempt(
        pool,
        makeDeps(store),
        makeInput(dir, undefined as unknown as ManagedAccount, {
          account: undefined,
          bin,
          prompt: 'follow-up',
          persistBinding: true,
          binding: store.get('dsh-sched-bg:acc_1'),
        }),
        makeSlot(),
      )
      assert.ok(rec2)
      await waitSettled(rec2)
      assert.equal(created.length, 1, 'follow-up turn reuses the warm process without respawning')
    } finally {
      pool.dispose()
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 })
    }
  })

  test('pool.retireProcess drains (never kills) a process that owns a protected sibling session or live worker child', () => {
    let rows: ProcessRow[] = [
      { pid: 8100, parentPid: process.pid, startedAtMs: 1, commandLine: 'agy acp' },
      { pid: 8101, parentPid: 8100, startedAtMs: 1, commandLine: 'python3 sibling_worker.py' },
    ]
    let closed = false
    let alive = true
    const proc = Object.assign(new EventEmitter(), {
      pid: 8100,
      isAlive: () => alive,
      isBusy: false,
      hasActivePrompt: () => false,
      hasOpenSession: (sid: string) => sid === 'sid-sibling',
      sessionCount: 1,
      lastUsedAt: Date.now(),
      close: () => { closed = true; alive = false },
      closeGracefully: async () => { closed = true; alive = false },
    })
    const pool = new AcpSessionPool({
      bin: () => 'agy',
      cfg: () => defaultConfig(),
      strays: { list: () => rows, kill: () => {} },
      createProcess: () => proc as unknown as AcpProcess,
    })

    try {
      pool.acquireProcess({ bin: 'agy', cwd: '/tmp', mode: 'auto', sandbox: false, agent: '' })
      // Sibling session has a standing recurring cron (protected).
      const cronRec = new RunRecording()
      cronRec.append({
        kind: 'step',
        stepKey: 'cron-1',
        stepKind: 'tool',
        state: 'DONE',
        text: 'created task-7',
        tool: { name: 'schedule', args: { CronExpression: '*/10 * * * *', IsDaemon: true, Prompt: 'check' }, output: 'created task-7' },
      })
      pool.noteAttemptSettled('sid-sibling', 'dsh-sibling', cronRec)

      pool.retireProcess(proc as unknown as AcpProcess, 'timeout')
      assert.equal(closed, false, 'retireProcess must drain instead of SIGTERMing a process with a protected sibling session')
      assert.equal(pool.status().drainingProcesses, 1)
      assert.equal(pool.status().activeProcesses, 0)
    } finally {
      pool.dispose()
    }
  })

  test('pool.retireProcess drains a process with a live worker child and closes it on evictIdle after the worker exits', () => {
    let rows: ProcessRow[] = [
      { pid: 8200, parentPid: process.pid, startedAtMs: 1, commandLine: 'agy acp' },
      { pid: 8201, parentPid: 8200, startedAtMs: 1, commandLine: 'python3 bg_job.py' },
    ]
    let closed = false
    let alive = true
    const proc = Object.assign(new EventEmitter(), {
      pid: 8200,
      isAlive: () => alive,
      isBusy: false,
      hasActivePrompt: () => false,
      hasOpenSession: () => false,
      sessionCount: 0,
      lastUsedAt: Date.now(),
      close: () => { closed = true; alive = false },
      closeGracefully: async () => { closed = true; alive = false },
    })
    const pool = new AcpSessionPool({
      bin: () => 'agy',
      cfg: () => defaultConfig(),
      strays: { list: () => rows, kill: () => {} },
      createProcess: () => proc as unknown as AcpProcess,
    })

    try {
      pool.acquireProcess({ bin: 'agy', cwd: '/tmp', mode: 'auto', sandbox: false, agent: '' })
      pool.retireProcess(proc as unknown as AcpProcess, 'timeout')
      assert.equal(closed, false, 'live worker child must put retired process into drain instead of killing it')
      assert.equal(pool.status().drainingProcesses, 1)

      // While worker still runs, evictIdle must keep the drained process alive.
      assert.equal(pool.evictIdle(Date.now() + 5_000), 0)
      assert.equal(closed, false)

      // Worker exits -> next evictIdle closes the drained process cleanly.
      rows = [rows[0]!]
      assert.equal(pool.evictIdle(Date.now() + 10_000), 1)
      assert.equal(closed, true)
      assert.equal(pool.status().drainingProcesses, 0)
    } finally {
      pool.dispose()
    }
  })

  test('full 3-turn lifecycle: turn 1 async run_command blocks turn 2 scheduleRelease, then turn 3 releases cleanly once task completes', async () => {
    const { root, brain, cleanup } = makeBrain('sid-3turn')
    const store = new SessionStore(join(root, 'sessions.json'))
    const account: ManagedAccount = { id: 'acc_1', alias: 'primary', email: 'a@example.com', dir: join(root, 'iso'), enabled: true, createdAt: 1, cooldowns: {}, quotas: {} }
    let turnNum = 0
    const cancelled: string[] = []
    let closed = false
    let alive = true
    let pendingTurn3 = false
    const listeners = new Map<string, Set<(u: Record<string, unknown>) => void>>()
    let resolveTurn2!: (r: Record<string, unknown>) => void

    const proc = Object.assign(new EventEmitter(), {
      pid: 9300,
      logFilePath: null,
      isAlive: () => alive,
      get isBusy() { return pendingTurn3 },
      hasActivePrompt: () => false,
      hasPendingPromptFor: (s: string) => s === 'sid-3turn' && pendingTurn3,
      hasOpenSession: (s: string) => s === 'sid-3turn',
      sessionCount: 1,
      lastUsedAt: Date.now(),
      advertisedCommands: [],
      stderrOffset: () => 0,
      readStderrSince: () => '',
      supportsImageBlocks: false,
      openSession: async () => ({ sessionId: 'sid-3turn', status: turnNum === 0 ? ('created' as const) : ('cached' as const), resumeFailed: false }),
      cancelSession: (sid: string) => { cancelled.push(sid) },
      closeSession: async () => {},
      close: () => { closed = true; alive = false },
      subscribeSession: (sid: string, fn: (u: Record<string, unknown>) => void) => {
        let s = listeners.get(sid)
        if (!s) { s = new Set(); listeners.set(sid, s) }
        s.add(fn)
        return () => { s?.delete(fn) }
      },
      prompt: async (opts: Parameters<typeof runAcpTurn>[1]) => {
        turnNum += 1
        if (turnNum === 1) {
          // Turn 1: non-IsDaemon run_command goes async after WaitMsBeforeAsync.
          opts.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'tc-bg', name: 'run_command', status: 'in_progress', rawInput: { CommandLine: 'python3 eval.py', WaitMsBeforeAsync: 500 } })
          opts.onUpdate({
            sessionUpdate: 'tool_call_update',
            toolCallId: 'tc-bg',
            status: 'completed',
            rawOutput: 'Tool is running as a background task with task id: sid-3turn/task-26',
          })
          opts.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Eval started in background.' } })
          return { stopReason: 'end_turn' }
        }
        const host: AcpTurnHost = {
          subscribeSession: (sid, fn) => proc.subscribeSession(sid, fn),
          request: () => {
            if (turnNum === 3) pendingTurn3 = true
            return new Promise<Record<string, unknown>>((resolve) => { resolveTurn2 = resolve })
          },
          cancelSession: (sid) => proc.cancelSession(sid),
        }
        const p = runAcpTurn(host, { ...opts, scheduleReleaseMs: 40 })
        setTimeout(() => {
          for (const fn of [...(listeners.get(opts.sessionId) ?? [])]) {
            fn({ sessionUpdate: 'tool_call', toolCallId: `tc-s-${turnNum}`, name: 'schedule', status: 'in_progress', rawInput: { DurationSeconds: 180, Prompt: 'poll' } })
            fn({ sessionUpdate: 'tool_call_update', toolCallId: `tc-s-${turnNum}`, status: 'completed' })
            fn({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Scheduled on turn ${turnNum}.` } })
          }
        }, 5)
        if (turnNum === 2) setTimeout(() => resolveTurn2({ stopReason: 'end_turn' }), 150)
        return await p
      },
    })

    const pool = new AcpSessionPool({
      bin: () => 'agy',
      cfg: () => ({ ...defaultConfig(), transport: 'acp', backgroundWakeup: true, scheduleReleaseSeconds: 1 }),
      strays: null,
      createProcess: () => proc as unknown as AcpProcess,
    })

    try {
      // Turn 1: launch background task-26.
      const rec1 = await runAcpAttempt(pool, makeDeps(store), makeInput(root, account, { prompt: 'run eval' }), makeSlot())
      assert.ok(rec1)
      await waitSettled(rec1)

      // Turn 2: task-26 is still alive -> schedule must NOT cancel or retire.
      const rec2 = await runAcpAttempt(pool, makeDeps(store), makeInput(root, account, { prompt: 'schedule check' }), makeSlot())
      assert.ok(rec2)
      await waitSettled(rec2)
      assert.deepEqual(cancelled, [], 'turn 2 must NOT send session/cancel while task-26 is still running')
      assert.equal(closed, false)

      // Task-26 completes on disk.
      writeFileSync(
        join(brain, '.system_generated', 'messages', 'done-26.json'),
        JSON.stringify({ id: 'd26', sender: 'sid-3turn/task-26', content: 'Task id "sid-3turn/task-26" finished with result: Command exited with code 0.' }),
      )

      // Turn 3: no background task left -> scheduleRelease fires ONCE and keeps proc alive!
      const rec3 = await runAcpAttempt(pool, makeDeps(store), makeInput(root, account, { prompt: 'schedule again' }), makeSlot())
      assert.ok(rec3)
      await waitSettled(rec3)
      assert.deepEqual(cancelled, ['sid-3turn'], 'turn 3 releases with exactly ONE session/cancel')
      assert.equal(closed, false, 'normal scheduleRelease keeps proc alive even while pendingTurn3 is still awaiting cancel ACK')
      assert.equal(pool.status().activeProcesses, 1)
    } finally {
      pool.dispose()
      cleanup()
    }
  })

  test('pure one-shot schedule grace protects process from eviction without blocking next turn scheduleRelease', () => {
    const pool = new AcpSessionPool({ bin: () => 'agy', cfg: () => defaultConfig(), strays: null })
    try {
      const now = 1_000_000
      const rec = new RunRecording()
      rec.append({
        kind: 'step',
        stepKey: 'sched-only',
        stepKind: 'tool',
        state: 'DONE',
        rawStatus: 'completed',
        text: '',
        tool: { name: 'schedule', args: { DurationSeconds: 60, Prompt: 'poll' } },
      })
      pool.noteAttemptSettled('sid-oneshot', 'dsh-oneshot', rec, undefined, now)
      // At t = now + 62s (inside the 30s ONE_SHOT_GRACE_MS window after wakeup):
      const atWakeup = now + 62_000
      assert.equal(pool.isSessionProtected('sid-oneshot', atWakeup), true, 'eviction protection covers the 30s grace')
      assert.equal(pool.hasBackgroundWorkFor('sid-oneshot', undefined, atWakeup), false, 'one-shot grace must NOT block the next turn from schedule-releasing')
    } finally {
      pool.dispose()
    }
  })
})
