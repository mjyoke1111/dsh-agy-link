import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { defaultConfig } from '../../../src/common/types.ts'
import { AcpProcess } from '../../../src/features/acp/client.ts'
import { AcpSessionPool } from '../../../src/features/acp/pool.ts'
import { writeContextTransferFile } from '../../../src/provider/context-transfer-file.ts'
import { FIXTURES_DIR } from '../../helpers/paths.ts'

const FIXTURE = join(FIXTURES_DIR, 'mock-acp-hardening.mjs')

test('issue #295: AcpSessionPool reuses the same process across turns with distinct DSH_MCP_ROUTE when sessionKey matches', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'agy-pool-reuse-'))
  const spawned: AcpProcess[] = []
  const pool = new AcpSessionPool({
    bin: () => FIXTURE,
    cfg: defaultConfig,
    strays: null,
    createProcess: (opts) => {
      const p = new AcpProcess({ ...opts, logFile: join(cwd, `acp-${spawned.length}.log`) })
      spawned.push(p)
      return p
    },
  })
  try {
    const p1 = pool.acquireProcess({
      bin: FIXTURE, cwd, mode: 'auto', sandbox: false, agent: '', preemptAutoUpdate: false,
      sessionKey: 'dsh-sess-1',
      env: { ...process.env, MOCK_ACP_MODE: 'chat', DSH_MCP_ROUTE: 'turn-1-route' },
    })
    assert.equal(p1.processRoute, 'turn-1-route')
    const opened1 = await p1.openSession({ cwd })
    const p2 = pool.acquireProcess({
      bin: FIXTURE, cwd, mode: 'auto', sandbox: false, agent: '', preemptAutoUpdate: false,
      sessionKey: 'dsh-sess-1',
      env: { ...process.env, MOCK_ACP_MODE: 'chat', DSH_MCP_ROUTE: 'turn-2-route' },
    })
    assert.equal(p2, p1, 'same sessionKey must reuse the live process across route rotations')
    assert.equal((await p2.openSession({ cwd, resumeId: opened1.sessionId })).status, 'cached')

    const other = pool.acquireProcess({
      bin: FIXTURE, cwd, mode: 'auto', sandbox: false, agent: '', preemptAutoUpdate: false,
      sessionKey: 'dsh-sess-2',
      env: { ...process.env, MOCK_ACP_MODE: 'chat', DSH_MCP_ROUTE: 'turn-1-route-other' },
    })
    assert.notEqual(other, p1, 'distinct sessionKeys must remain isolated')

    const aux = pool.acquireProcess({
      bin: FIXTURE, cwd, mode: 'auto', sandbox: false, agent: '', preemptAutoUpdate: false,
      env: { ...process.env, MOCK_ACP_MODE: 'chat', DSH_MCP_ROUTE: 'aux-route-only' },
    })
    assert.notEqual(aux, p1, 'unkeyed/aux sessions without sessionKey keep scope isolation')
    assert.equal(spawned.length, 3)
  } finally {
    const exits = spawned.filter((p) => p.isAlive()).map((p) => once(p, 'exit'))
    pool.dispose()
    await Promise.all(exits)
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('issue #295: writeContextTransferFile preserves deterministic path and renews mtime without rewriting', async () => {
  const prevHome = process.env.DSH_HOME
  const tmp = mkdtempSync(join(tmpdir(), 'agy-ctx-lease-'))
  process.env.DSH_HOME = tmp
  try {
    const body = 'A'.repeat(2048)
    const first = await writeContextTransferFile('sess-lease', body)
    assert.ok(first)
    const oldTime = new Date(Date.now() - 60_000)
    utimesSync(first, oldTime, oldTime)
    const inoBefore = statSync(first).ino
    const second = await writeContextTransferFile('sess-lease', body)
    assert.equal(second, first)
    assert.equal(statSync(second).ino, inoBefore, 'existing archive should have its mtime refreshed in place')
    assert.ok(statSync(second).mtimeMs > oldTime.getTime(), 'mtime should be renewed')
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(tmp, { recursive: true, force: true })
  }
})
