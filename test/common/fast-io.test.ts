import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { clearFastIoCaches, memoByStat, readHeadBytes, readJsonCached, readTailDelta, readTextCached, statSafe } from '../../src/common/fast-io.ts'

test('fast-io statSafe, readHeadBytes, readTailDelta, and stat-validated caches', (t) => {
  clearFastIoCaches()
  const dir = mkdtempSync(join(tmpdir(), 'agy-fast-io-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const missing = join(dir, 'nope.json')
  assert.equal(statSafe(missing), null)
  assert.equal(readHeadBytes(missing), null)
  assert.equal(readTailDelta(missing, 0), null)
  assert.equal(readTextCached(missing), null)
  assert.deepEqual(readJsonCached(missing, { ok: false }), { ok: false })

  const txt = join(dir, 'log.txt')
  writeFileSync(txt, 'hello world line 1\n', 'utf8')
  assert.equal(readHeadBytes(txt, 5), 'hello')
  const d1 = readTailDelta(txt, 0)
  assert.equal(d1?.text, 'hello world line 1\n')
  assert.equal(readTailDelta(txt, d1!.offset)?.text, '')
  appendFileSync(txt, 'line 2\n', 'utf8')
  const d2 = readTailDelta(txt, d1!.offset)
  assert.equal(d2?.text, 'line 2\n')
  writeFileSync(txt, 'short', 'utf8')
  assert.equal(readTailDelta(txt, d2!.offset)?.text, 'short')

  assert.equal(readTextCached(txt), 'short')
  assert.equal(readTextCached(txt), 'short')
  writeFileSync(txt, 'updated-text', 'utf8')
  assert.equal(readTextCached(txt), 'updated-text')

  const jf = join(dir, 'data.json')
  writeFileSync(jf, JSON.stringify({ n: 1 }), 'utf8')
  const first = readJsonCached(jf, { n: 0 })
  assert.deepEqual(first, { n: 1 })
  assert.equal(readJsonCached(jf, { n: 0 }), first)
  writeFileSync(jf, '{broken!', 'utf8')
  assert.deepEqual(readJsonCached(jf, { n: 9 }), { n: 9 })

  const cache = new Map()
  let loads = 0
  writeFileSync(jf, JSON.stringify({ n: 2 }), 'utf8')
  assert.equal(memoByStat(cache, 'k', jf, () => ++loads), 1)
  assert.equal(memoByStat(cache, 'k', jf, () => ++loads), 1)
  writeFileSync(jf, JSON.stringify({ n: 22 }), 'utf8')
  assert.equal(memoByStat(cache, 'k', jf, () => ++loads), 2)
  assert.equal(memoByStat(cache, 'k', missing, () => ++loads), null)
})
