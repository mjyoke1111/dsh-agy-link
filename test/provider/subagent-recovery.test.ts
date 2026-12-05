import test, { describe } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Message } from '@deepseek-ai/dsh-llm'
import { SubagentTracker } from '../../src/features/subagent/tracker.ts'
import { SessionStore, type SessionBinding } from '../../src/host/sessions.ts'
import { RunRecording } from '../../src/host/recording.ts'
import { finalizeAttempt } from '../../src/provider/finalize.ts'
import { buildPromptPlan } from '../../src/provider/prompt.ts'
import { INTERRUPTION_NOTICE } from '../../src/provider/prompt-identity.ts'
import { rebuildAcpSession } from '../../src/features/acp/rebuild.ts'
import { defaultConfig, Err } from '../../src/common/types.ts'
import { setAgyDbDir } from '../../src/runtime/agy/db/paths.ts'
import {
  AUTO_RESUME_CONTINUATION_NOTICE,
  formatInterruptedSubagentsNotice,
  isAutoResumeContinuation,
  mergeInterruptedSubagents,
  scanAliveSubagentsOnDisk,
} from '../../src/provider/subagent-recovery.ts'

function makeUserMsg(text: string, source?: Record<string, unknown>): Message {
  return {
    role: 'user',
    content: [{ type: 'text', text }],
    ...(source ? { source } : {}),
  } as unknown as Message
}

describe('Antigravity internal subagent restart recovery', () => {
  test('detects auto-resume continuation messages and ignores regular human prompts', () => {
    assert.equal(isAutoResumeContinuation([makeUserMsg('Continue', { kind: 'user', autoResume: true })]), true)
    assert.equal(isAutoResumeContinuation([makeUserMsg('Continue', { kind: 'auto-resume' })]), true)
    assert.equal(isAutoResumeContinuation([makeUserMsg('Continue', { kind: 'user', rpcId: 'dsh-auto-resume:123' })]), true)
    assert.equal(isAutoResumeContinuation([makeUserMsg('New question', { kind: 'user' })]), false)
    assert.equal(isAutoResumeContinuation([makeUserMsg('New question', { kind: 'user', rpcId: 'req-1' })]), false)
  })

  test('scans alive subagents on disk, merges with persisted records, and formats notice', () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-subrec-'))
    try {
      const convDir = join(root, '.gemini', 'antigravity-cli', 'conversations')
      const brainBase = join(root, '.gemini', 'antigravity-cli', 'brain')
      const subDir = join(brainBase, 'main-1', '.system_generated', 'subagents')
      mkdirSync(convDir, { recursive: true })
      mkdirSync(subDir, { recursive: true })
      setAgyDbDir(convDir)

      writeFileSync(join(subDir, 'sub-alive.json'), JSON.stringify({
        conversationId: 'sub-alive',
        state: 'SUBAGENT_STATE_ALIVE',
        subagentDescriptor: { role: 'Backend Researcher', typeName: 'research' },
      }))
      writeFileSync(join(subDir, 'sub-done.json'), JSON.stringify({
        conversationId: 'sub-done',
        state: 'SUBAGENT_STATE_FINISHED',
        subagentDescriptor: { role: 'Finished Worker', typeName: 'self' },
      }))

      const onDisk = scanAliveSubagentsOnDisk('main-1', root)
      assert.equal(onDisk.length, 1)
      assert.equal(onDisk[0]!.conversationId, 'sub-alive')
      assert.equal(onDisk[0]!.role, 'Backend Researcher')
      assert.equal(onDisk[0]!.typeName, 'research')

      const merged = mergeInterruptedSubagents(
        [{ conversationId: 'sub-alive', role: 'Backend Researcher', typeName: 'research', lastAction: 'Reading file: auth.ts' }],
        [...onDisk, { conversationId: 'sub-extra', role: 'Test Writer', typeName: 'self' }],
      )
      assert.equal(merged.length, 2)
      assert.equal(merged[0]!.lastAction, 'Reading file: auth.ts')
      assert.equal(merged[1]!.conversationId, 'sub-extra')

      const notice = formatInterruptedSubagentsNotice(merged)
      assert.ok(notice.includes('sub-alive'))
      assert.ok(notice.includes('Backend Researcher'))
      assert.ok(notice.includes('Reading file: auth.ts'))
      assert.ok(notice.includes('sub-extra'))
      assert.equal(formatInterruptedSubagentsNotice([]), '')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('SubagentTracker.activeSubagents preserves running subagents across stop()', () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-track-stop-'))
    try {
      const convDir = join(root, '.gemini', 'antigravity-cli', 'conversations')
      const brainBase = join(root, '.gemini', 'antigravity-cli', 'brain')
      const subDir = join(brainBase, 'parent-9', '.system_generated', 'subagents')
      mkdirSync(convDir, { recursive: true })
      mkdirSync(subDir, { recursive: true })
      setAgyDbDir(convDir)

      writeFileSync(join(subDir, 'sub-run.json'), JSON.stringify({
        conversationId: 'sub-run',
        state: 'SUBAGENT_STATE_ALIVE',
        subagentDescriptor: { role: 'API Auditor', typeName: 'research' },
      }))
      writeFileSync(join(subDir, 'sub-dead.json'), JSON.stringify({
        conversationId: 'sub-dead',
        state: 'SUBAGENT_STATE_FINISHED',
        subagentDescriptor: { role: 'Old Worker', typeName: 'self' },
      }))

      const tracker = new SubagentTracker({
        conversationId: 'parent-9',
        accountHome: root,
        onEvent: () => {},
        pollIntervalMs: 60_000,
      })
      tracker.start()
      assert.equal(tracker.activeSubagents().length, 1)
      assert.equal(tracker.activeSubagents()[0]!.conversationId, 'sub-run')

      tracker.stop()
      const afterStop = tracker.activeSubagents()
      assert.equal(afterStop.length, 1)
      assert.equal(afterStop[0]!.conversationId, 'sub-run')
      assert.equal(afterStop[0]!.role, 'API Auditor')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('finalizeAttempt persists interruptedSubagents on abort and clears them on clean success', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-fin-sub-'))
    try {
      const store = new SessionStore(join(root, 'sessions.json'))
      const rec = new RunRecording('r1')
      const msgs = [makeUserMsg('Do big task', { kind: 'user' })]

      await finalizeAttempt({
        rec,
        outcome: { code: 1, signal: null, timedOut: false, aborted: true, capped: false, stdout: '', stderrTail: '', durationMs: 500 },
        failure: { kind: 'aborted', code: Err.AGY_ERROR, message: 'ACP prompt cancelled' },
        store,
        family: 'google',
        persistBinding: true,
        sessionAccountKey: 's1:acc1',
        conversationId: 'cid-1',
        messages: msgs,
        model: 'gemini-3-flash',
        activeModel: 'gemini-3-flash',
        superseded: false,
        newlySentImageIds: [],
        rawErrText: '',
        runLogText: '',
        silentTimeout: false,
        sessionKey: 's1',
        interruptedSubagents: [{ conversationId: 'sub-77', role: 'Test Engineer', typeName: 'self', lastAction: 'Running command: npm test' }],
        clearNetworkStreak: () => {},
        dropFailoverBudget: () => {},
        clearRateLimitFailover: () => {},
        sharesSingleEgress: () => false,
      })

      const abortedBinding = store.get('s1:acc1')
      assert.equal(abortedBinding?.interrupted, true)
      assert.equal(abortedBinding?.interruptedSubagents?.length, 1)
      assert.equal(abortedBinding?.interruptedSubagents?.[0]?.conversationId, 'sub-77')

      const rec2 = new RunRecording('r2')
      rec2.append({ kind: 'result', ok: true, response: 'All done', conversationId: 'cid-1', usage: {} as never, raw: {} })
      await finalizeAttempt({
        rec: rec2,
        outcome: { code: 0, signal: null, timedOut: false, aborted: false, capped: false, stdout: '', stderrTail: '', durationMs: 300 },
        failure: null,
        store,
        family: 'google',
        persistBinding: true,
        sessionAccountKey: 's1:acc1',
        binding: abortedBinding,
        conversationId: 'cid-1',
        messages: [...msgs, makeUserMsg('Continue', { kind: 'user', autoResume: true })],
        model: 'gemini-3-flash',
        activeModel: 'gemini-3-flash',
        superseded: false,
        newlySentImageIds: [],
        rawErrText: '',
        runLogText: '',
        silentTimeout: false,
        sessionKey: 's1',
        clearNetworkStreak: () => {},
        dropFailoverBudget: () => {},
        clearRateLimitFailover: () => {},
        sharesSingleEgress: () => false,
      })

      const cleanBinding = store.get('s1:acc1')
      assert.equal(cleanBinding?.interrupted, undefined)
      assert.equal(cleanBinding?.interruptedSubagents, undefined)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('buildPromptPlan uses continuation notice for auto-resume and injects interruptedSubagents', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-plan-sub-'))
    try {
      const store = new SessionStore(join(root, 'sessions.json'))
      const binding: SessionBinding = {
        conversationId: 'cid-resume',
        lastMessageCount: 1,
        updatedAt: Date.now(),
        model: 'gemini-3-flash',
        interrupted: true,
        interruptedSubagents: [
          { conversationId: 'sub-42', role: 'Schema Analyst', typeName: 'research', lastAction: 'Reading file: schema.ts' },
        ],
      }
      store.set('s1', binding)
      const cfg = { ...defaultConfig(), forwardSystemPrompt: false }
      const baseCtx = {
        isAux: false, isTranslateSession: false, translateSession: null, sessionKey: 's1',
        isImage: false, workspaceRoot: root, neutralAuxWorkspace: false,
        isCompaction: false, isTitle: false, isReview: false, isCustomAux: false,
      }
      const policy = { persistBinding: () => true, allowForeignOneShot: () => false } as never
      const deps = {
        store,
        deliverContext: async () => '',
        getActiveRun: () => undefined,
        recentlyCompactedSessions: new Map(),
      }

      // Case A: Auto-resume prompt -> continuation notice (NOT "do not continue") + subagent list
      const autoPlan = await buildPromptPlan({
        options: {
          messages: [
            makeUserMsg('Build feature', { kind: 'user' }),
            makeUserMsg('The engine restarted while this turn was in progress.', { kind: 'user', autoResume: true }),
          ],
        } as never,
        cfg, ctx: baseCtx as never, policy, account: undefined,
        model: 'gemini-3-flash', activeModel: 'gemini-3-flash', deps: deps as never,
      })
      assert.ok(autoPlan.prompt.includes(AUTO_RESUME_CONTINUATION_NOTICE))
      assert.equal(autoPlan.prompt.includes(INTERRUPTION_NOTICE), false)
      assert.ok(autoPlan.prompt.includes('sub-42'))
      assert.ok(autoPlan.prompt.includes('Schema Analyst'))

      // Case B: Regular human prompt after abort -> preserves INTERRUPTION_NOTICE + includes subagent list
      const humanPlan = await buildPromptPlan({
        options: {
          messages: [
            makeUserMsg('Build feature', { kind: 'user' }),
            makeUserMsg('Actually do something else', { kind: 'user' }),
          ],
        } as never,
        cfg, ctx: baseCtx as never, policy, account: undefined,
        model: 'gemini-3-flash', activeModel: 'gemini-3-flash', deps: deps as never,
      })
      assert.ok(humanPlan.prompt.includes(INTERRUPTION_NOTICE))
      assert.ok(humanPlan.prompt.includes('sub-42'))

      // Case C: Hard SIGKILL (binding.interrupted not persisted) + alive subagent on disk -> still discovered on auto-resume
      const convDir = join(root, '.gemini', 'antigravity-cli', 'conversations')
      const subDir = join(root, '.gemini', 'antigravity-cli', 'brain', 'cid-sigkill', '.system_generated', 'subagents')
      mkdirSync(convDir, { recursive: true })
      mkdirSync(subDir, { recursive: true })
      setAgyDbDir(convDir)
      writeFileSync(join(subDir, 'sub-kill-9.json'), JSON.stringify({
        conversationId: 'sub-kill-9',
        state: 'SUBAGENT_STATE_ALIVE',
        subagentDescriptor: { role: 'Crash Survivor', typeName: 'self' },
      }))
      store.set('s2:acc-kill', {
        conversationId: 'cid-sigkill',
        lastMessageCount: 1,
        updatedAt: Date.now(),
        model: 'gemini-3-flash',
      })
      const sigkillPlan = await buildPromptPlan({
        options: {
          messages: [
            makeUserMsg('Long task', { kind: 'user' }),
            makeUserMsg('The engine restarted while this turn was in progress.', { kind: 'user', autoResume: true }),
          ],
        } as never,
        cfg,
        ctx: { ...baseCtx, sessionKey: 's2' } as never,
        policy,
        account: { id: 'acc-kill', dir: root } as never,
        model: 'gemini-3-flash',
        activeModel: 'gemini-3-flash',
        deps: deps as never,
      })
      assert.ok(sigkillPlan.prompt.includes('sub-kill-9'))
      assert.ok(sigkillPlan.prompt.includes('Crash Survivor'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('rebuildAcpSession preserves interruptedSubagents notice on rebuilt session', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-rebuild-sub-'))
    try {
      const store = new SessionStore(join(root, 'sessions.json'))
      const binding: SessionBinding = {
        conversationId: 'old-sid',
        lastMessageCount: 1,
        updatedAt: Date.now(),
        interrupted: true,
        interruptedSubagents: [{ conversationId: 'sub-rebuilt', role: 'Docs Writer', typeName: 'self' }],
      }
      store.set('s1', binding)
      const input = {
        cfg: defaultConfig(),
        sessionKey: 's1',
        sessionAccountKey: 's1',
        binding,
        prompt: 'Continue task',
        addDirs: [root],
        messages: [makeUserMsg('Continue task', { kind: 'user', autoResume: true })],
        activeModel: 'gemini-3-flash',
        permissionMode: 'default',
        freshPromptPlan: async () => ({
          prompt: 'Fresh rebuilt prompt',
          addDirs: [root],
          stagedImages: [],
          newlySentImageIds: [],
        }),
      }
      const res = await rebuildAcpSession({
        deps: { store } as never,
        input: input as never,
        proc: {} as never,
        previousSid: 'old-sid',
        workspaceRoot: root,
      })
      assert.ok(res.prompt.includes('sub-rebuilt'))
      assert.ok(res.prompt.includes('Docs Writer'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
