import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, test } from 'node:test'

import {
  compactToolAlias, compactToolAliasJs, compactToolAliasesBatch, compactToolAliasesBatchJs,
  extractTaskIdFast, extractTaskIdJs, frameNdjsonChunk, frameNdjsonChunkJs,
  hasBackgroundHandoffFast, hasBackgroundHandoffJs, isTerminalLogFast, isTerminalLogJs,
  isTaskFinishedFast, isTaskFinishedJs, parseAcpNdjsonBatch, parseAcpNdjsonBatchJs,
  compactToolAliasesBuffer, compactToolAliasesBufferJs,
  extractAcpStreamSummary, extractAcpStreamSummaryJs,
  scanBackgroundSignals, scanBackgroundSignalsJs,
  scanBackgroundSignalsBuffer, scanBackgroundSignalsBufferJs,
} from '../../src/common/native-fast.ts'
import { defaultConfig } from '../../src/common/types.ts'
import { ActiveWorkGuard } from '../../src/features/acp/active-work.ts'
import { AcpProcess } from '../../src/features/acp/client.ts'
import { AcpSessionPool } from '../../src/features/acp/pool.ts'
import { acpUpdateToAgyEvents, createAcpStreamState } from '../../src/features/acp/protocol.ts'
import { runAcpTurn, type AcpTurnHost } from '../../src/features/acp/turn.ts'
import { ActiveRunTracker } from '../../src/host/active-runs.ts'
import { readJsonBody } from '../../src/host/read-json-body.ts'
import { RunRecording } from '../../src/host/recording.ts'

describe('Rust agy-link-fast N-API parity with pure-TS fallback', () => {
  test('frameNdjsonChunk parity across CRLF, partial lines, blank lines, and oversized drops', () => {
    const cases: Array<[string, string, number, boolean]> = [
      ['', '{"a":1}\r\n\n  {"b":2}\n{"partial":', 1024, false],
      ['{"partial":', 'true}\n{"c":3}\n', 1024, false],
      ['', 'a'.repeat(500) + '\n{"ok":1}\n', 1024, false],
      ['', 'x'.repeat(100), 64, false],
      ['', 'still-dropping\n{"recovered":true}\n', 64, true],
      ['', 'no-newline-still-dropping', 64, true],
    ]
    for (const [rem, chunk, maxLen, drop] of cases) {
      assert.deepEqual(
        frameNdjsonChunk(rem, chunk, maxLen, drop),
        frameNdjsonChunkJs(rem, chunk, maxLen, drop),
      )
    }
  })

  test('parseAcpNdjsonBatch parity across responses, updates, tool handoffs, and server requests', () => {
    const ndjson = [
      JSON.stringify({ jsonrpc: '2.0', id: 7, result: { stopReason: 'end_turn' } }),
      JSON.stringify({ jsonrpc: '2.0', id: 8, error: { code: -32000, message: 'boom' } }),
      JSON.stringify({ jsonrpc: '2.0', id: 'perm-1', method: 'session/request_permission', params: { sessionId: 'sid-1' } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sid-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello world' } } } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sid-1', update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-9', name: 'run_command', status: 'COMPLETED', rawOutput: 'Tool is running as a background task with task id: sid-1/task-42' } } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sid-1', update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-10', title: 'bash', status: 'completed', rawOutput: { output: '' }, content: [{ type: 'content', content: { type: 'text', text: 'Command is running in the background with task id: sid-1/task-43' } }] } } }),
      'not-json-at-all',
    ].join('\n') + '\n'
    assert.deepEqual(parseAcpNdjsonBatch(ndjson), parseAcpNdjsonBatchJs(ndjson))
  })

  test('compactToolAlias & batch parity with 64-char composed limit and collision resolution', () => {
    const names = [
      'bash',
      'mcp__github__create_pull_request',
      'mcp__github__add_reply_to_pull_request_comment',
      'mcp__github-mjyoke__list_repository_collaborators',
      'mcp__enterprise_cluster_manager__synchronize_all_distributed_workflow_pipelines_v2',
      'mcp__enterprise_cluster_manager__synchronize_all_distributed_workflow_pipelines_v2',
      'weird.tool/name:with spaces!and*chars_'.repeat(3),
    ]
    for (const n of names) {
      const got = compactToolAlias(n, 44)
      const ref = compactToolAliasJs(n, 44)
      assert.equal(got, ref)
      assert.match('mcp_dsh-tools-65535_' + got, /^[a-zA-Z0-9_-]{1,64}$/)
    }
    assert.deepEqual(compactToolAliasesBatch(names, 44), compactToolAliasesBatchJs(names, 44))
  })

  test('background signal scanners maintain 100% parity with JS regexes', () => {
    const samples = [
      '',
      'Normal output without keywords',
      'Tool is running as a background task with task id: conv-1/task-26',
      'Command is running in the background with task id: conv-1/task-31',
      'Running in background (task-32)',
      'Command did not finish within 500ms and continues running in the background. Task ID: conv-1/task-33',
      'Command exited with code 0.\n\nCommand output:\nRunning in background',
      'The command exited with code 127.',
      'Process stopped [exit code 137]',
      '[command timed out after 300s]',
      'Task id "sid/task-88" finished with result: ok',
      'Task id "sid/task-89" finished with status: failed',
      'Background task started for indexing',
      'Still running as a background job',
      'mytask-99 is not a word boundary task',
      'Prefix TASK-101 suffix',
    ]
    for (const s of samples) {
      assert.equal(hasBackgroundHandoffFast(s), hasBackgroundHandoffJs(s), `handoff mismatch: ${s}`)
      assert.equal(extractTaskIdFast(s), extractTaskIdJs(s), `taskId mismatch: ${s}`)
      assert.equal(isTerminalLogFast(s), isTerminalLogJs(s), `terminalLog mismatch: ${s}`)
      assert.equal(isTaskFinishedFast(s), isTaskFinishedJs(s), `taskFinished mismatch: ${s}`)
    }
    assert.deepEqual(scanBackgroundSignals(samples), scanBackgroundSignalsJs(samples))
  })

  test('zero-copy Buffer SIMD batch APIs maintain 100% parity with JS fallback', () => {
    const ndjson = Buffer.from([
      JSON.stringify({ jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn' } }),
      JSON.stringify({ jsonrpc: '2.0', id: 'r-1', method: 'session/request_permission', params: { sessionId: 's1' } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello ' } } } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'world\n!' } } } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } } } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', name: 'run_command', status: 'completed', rawOutput: 'Tool is running as a background task with task id: s1/task-77' } } }),
    ].join('\n') + '\n', 'utf8')
    assert.deepEqual(extractAcpStreamSummary(ndjson), extractAcpStreamSummaryJs(ndjson))

    const toolsBuf = Buffer.from([
      'mcp__github__create_pull_request',
      'mcp__github__create_pull_request',
      'mcp__github-mjyoke__update_pull_request_branch',
      'mcp__enterprise_cluster_manager__synchronize_all_distributed_workflow_pipelines_v2',
      'bash',
    ].join('\n'), 'utf8')
    assert.equal(
      compactToolAliasesBuffer(toolsBuf, 44).toString('utf8'),
      compactToolAliasesBufferJs(toolsBuf, 44).toString('utf8'),
    )

    const sigBuf = Buffer.from([
      'Normal output',
      'Tool is running as a background task with task id: c/task-42',
      'Command exited with code 0.\n\nCommand output:\nRunning in background',
      'Task id "c/task-43" finished with result: ok',
    ].join('\0'), 'utf8')
    const gotSig = scanBackgroundSignalsBuffer(sigBuf)
    const refSig = scanBackgroundSignalsBufferJs(sigBuf)
    assert.equal(gotSig.flags.equals(refSig.flags), true)
    assert.equal(gotSig.handoffCount, refSig.handoffCount)
    assert.equal(gotSig.terminalLogCount, refSig.terminalLogCount)
    assert.equal(gotSig.taskFinishedCount, refSig.taskFinishedCount)
    assert.equal(gotSig.taskIdCount, refSig.taskIdCount)
  })
})

describe('Ponytail audit regression tests', () => {
  test('turn.ts ignores failed long schedules when computing scheduleRelease delayMs', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
    let listener: ((u: Record<string, unknown>) => void) | null = null
    const host: AcpTurnHost = {
      subscribeSession: (_sid, fn) => { listener = fn; return () => { listener = null } },
      request: () => new Promise<Record<string, unknown>>(() => {}),
      cancelSession: () => {},
    }
    let releasedDelay = 0
    const pending = runAcpTurn(host, {
      sessionId: 'sid-delay',
      text: 'schedule test',
      timeoutMs: 60_000,
      idleTimeoutMs: 60_000,
      scheduleReleaseMs: 1_000,
      onScheduleRelease: ({ delayMs }) => { releasedDelay = delayMs },
      onUpdate: () => {},
    })
    await Promise.resolve()
    // Failed 3600s schedule must NOT inflate the valid 30s schedule delay!
    listener!({ sessionUpdate: 'tool_call', toolCallId: 'tc-bad', name: 'schedule', status: 'failed', rawInput: { DurationSeconds: 3600, Prompt: 'bad' } })
    listener!({ sessionUpdate: 'tool_call', toolCallId: 'tc-ok', name: 'schedule', status: 'completed', rawInput: { DurationSeconds: 30, Prompt: 'good' } })
    t.mock.timers.tick(1_200)
    const res = await pending
    assert.equal(res._agyScheduleRelease, true)
    assert.equal(releasedDelay, 30_000)
  })

  test('AcpProcess isolates throwing session listeners without corrupting NDJSON framing buffer', () => {
    const proc = new AcpProcess({ bin: 'agy', cwd: '/tmp', permissionMode: 'skip', sandbox: false, preemptAutoUpdate: false })
    const seen: string[] = []
    proc.subscribeSession('sid-1', () => { throw new Error('bad subscriber') })
    proc.subscribeSession('sid-1', (u) => { seen.push(String((u.content as { text?: string })?.text ?? '')) })
    const line1 = JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sid-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'first' } } } })
    const line2 = JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sid-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'second' } } } })
    ;(proc as unknown as { consumeStdout(s: string): void }).consumeStdout(line1 + '\n' + line2 + '\n')
    ;(proc as unknown as { consumeStdout(s: string): void }).consumeStdout('')
    assert.deepEqual(seen, ['first', 'second'])
  })

  test('ActiveRunTracker.latestGen evicts inactive sessions even when oldest entry stays active', () => {
    const tracker = new ActiveRunTracker()
    const pinned = new RunRecording('pinned-run')
    tracker.register('long-lived-session', pinned)
    for (let i = 0; i < 400; i++) {
      const r = new RunRecording(`run-${i}`)
      tracker.register(`ephemeral-${i}`, r)
      tracker.unregister(`ephemeral-${i}`, r)
    }
    const genSize = (tracker as unknown as { latestGen: Map<string, number> }).latestGen.size
    assert.ok(genSize <= 257, `latestGen should remain bounded, got ${genSize}`)
  })

  test('ActiveWorkGuard prunes expired one-shot sessions to stay bounded', () => {
    const guard = new ActiveWorkGuard(null)
    const t0 = 1_000_000
    for (let i = 0; i < 120; i++) {
      guard.recordSignals({
        acpSessionId: `sid-${i}`,
        sessionKey: `dsh-${i}`,
        signals: {
          schedules: [{ stepKey: 's', delayMs: 1_000, durationSeconds: 1, prompt: 'p', timerCondition: 'never' }],
          backgroundTools: [],
          recurringCrons: [],
          killedTaskIds: [],
          ignoredRecurringCron: false,
        },
        now: t0 + i * 1_000,
      })
    }
    const beforeExplicit = (guard as unknown as { sessions: Map<string, unknown> }).sessions.size
    assert.ok(beforeExplicit < 120, `auto-prune should already reclaim expired entries, got ${beforeExplicit}`)
    const pruned = guard.pruneExpired(t0 + 600_000)
    assert.equal(pruned, beforeExplicit)
    assert.equal((guard as unknown as { sessions: Map<string, unknown> }).sessions.size, 0)
    guard.dispose()
  })

  test('AcpSessionPool.evictAccount drains instead of closing a process with live worker children', () => {
    let closed = false
    const proc = Object.assign(new EventEmitter(), {
      pid: 7777,
      isAlive: () => !closed,
      isBusy: false,
      hasActivePrompt: () => false,
      hasOpenSession: () => false,
      sessionCount: 0,
      lastUsedAt: Date.now(),
      close: () => { closed = true },
      closeGracefully: async () => { closed = true },
    })
    const pool = new AcpSessionPool({
      bin: () => 'agy',
      cfg: () => defaultConfig(),
      strays: {
        list: () => [
          { pid: 7777, parentPid: process.pid, startedAtMs: 1, commandLine: 'agy acp' },
          { pid: 7778, parentPid: 7777, startedAtMs: 1, commandLine: 'python3 trainer.py' },
        ],
        kill: () => {},
      },
      createProcess: () => proc as unknown as AcpProcess,
    })
    try {
      pool.acquireProcess({ bin: 'agy', cwd: '/tmp', accountId: 'acc_1', mode: 'auto', sandbox: false, agent: '' })
      pool.evictAccount('acc_1', false)
      assert.equal(closed, false, 'evictAccount must drain a process with active worker children')
      assert.equal(pool.status().drainingProcesses, 1)
    } finally {
      pool.dispose()
    }
  })

  test('protocol.ts caps toolArgsByCallId to 512 entries on massive turns', () => {
    const state = createAcpStreamState()
    for (let i = 0; i < 700; i++) {
      acpUpdateToAgyEvents('sid-1', { sessionUpdate: 'tool_call', toolCallId: `tc-${i}`, name: 'read', status: 'completed', rawInput: { path: `/f/${i}` } }, state)
    }
    assert.equal(state.toolArgsByCallId.size, 512)
    assert.equal(state.toolArgsByCallId.has('tc-0'), false)
    assert.equal(state.toolArgsByCallId.has('tc-699'), true)
  })

  test('readJsonBody detaches all stream listeners after settling', async () => {
    const emitter = new EventEmitter()
    const p = readJsonBody(emitter)
    emitter.emit('data', Buffer.from('{"hello":"world"}'))
    emitter.emit('end')
    const res = await p
    assert.equal(res.invalid, false)
    assert.deepEqual(res.value, { hello: 'world' })
    assert.equal(emitter.listenerCount('data'), 0)
    assert.equal(emitter.listenerCount('end'), 0)
    assert.equal(emitter.listenerCount('error'), 0)
    assert.equal(emitter.listenerCount('aborted'), 0)
    assert.equal(emitter.listenerCount('close'), 0)
  })
})
