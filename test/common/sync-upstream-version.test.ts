import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computeForkVersion, ensureForkFiles } from '../../scripts/sync-upstream-version.mjs'

test('computeForkVersion follows <upstream>-plus.<rev> SemVer discipline without downgrading', () => {
  assert.equal(computeForkVersion('0.6.138', '0.6.138'), '0.6.138-plus.1')
  assert.equal(computeForkVersion('0.6.138-plus.1', '0.6.138'), '0.6.138-plus.1')
  assert.equal(computeForkVersion('0.6.138-plus.2', '0.6.138'), '0.6.138-plus.2')
  assert.equal(computeForkVersion('0.6.138-plus.1', '0.6.138', true), '0.6.138-plus.2')
  assert.equal(computeForkVersion('0.6.138-plus.4', '0.6.139'), '0.6.139-plus.1')
  assert.equal(computeForkVersion('0.6.138-plus.4', '0.6.139', true), '0.6.139-plus.1')
  assert.throws(() => computeForkVersion('0.6.138', 'not-a-semver'))
})

test('ensureForkFiles preserves CHANGELOG.fork.md, CREDITS.md, and SECURITY.md idempotently', () => {
  const res = ensureForkFiles(['dist', 'README.md', 'CHANGELOG.md'])
  assert.deepEqual(res, ['dist', 'README.md', 'CHANGELOG.md', 'CHANGELOG.fork.md', 'CREDITS.md', 'SECURITY.md'])
  assert.deepEqual(ensureForkFiles(res), res)
})
