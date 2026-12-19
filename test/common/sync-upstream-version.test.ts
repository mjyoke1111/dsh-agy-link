import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { applyForkMetadata, computeForkVersion, ensureForkFiles } from '../../scripts/sync-upstream-version.mjs'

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

test('applyForkMetadata preserves the fork dshGo manifest when adopting upstream package.json', () => {
	const dir = mkdtempSync(join(tmpdir(), 'agy-sync-'))
	try {
		const forkPkg = join(dir, 'fork-package.json')
		writeFileSync(forkPkg, JSON.stringify({ dshGo: { v: 1, title: 'Antigravity Orchestrator' } }))
		writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.6.182', files: ['dist'] }))
		applyForkMetadata(dir, { upstreamVersion: '0.6.182', currentVersion: '0.6.138-plus.10', forkPackagePath: forkPkg })
		const out = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
		assert.deepEqual(out.dshGo, { v: 1, title: 'Antigravity Orchestrator' })
		assert.equal(out.version, '0.6.182-plus.1')
		assert.ok(out.files.includes('CHANGELOG.fork.md'))
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})
