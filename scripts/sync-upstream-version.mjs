#!/usr/bin/env node
// Professional fork SemVer helper for mjyoke1111/dsh-agy-link.
//
// Versioning scheme: `<upstream-semver>-plus.<rev>` (e.g. `0.6.138-plus.2`).
// - When upstream bumps `X.Y.Z`, fork revision resets cleanly to `X.Y.Z-plus.1`.
// - When fork-only changes ship on the same upstream base (`--bump-fork`),
//   revision increments (`-plus.1` -> `-plus.2`).
// - Preserves fork repository/bugs/homepage URLs AND required fork `files`
//   entries (`CHANGELOG.fork.md`, `CREDITS.md`, `SECURITY.md`) even if an
//   upstream merge checked out upstream's `package.json` before running.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const FORK_SLUG = 'mjyoke1111/dsh-agy-link'
const FORK_REPO_URL = `git+https://github.com/${FORK_SLUG}.git`
const FORK_BUGS_URL = `https://github.com/${FORK_SLUG}/issues`
const FORK_HOMEPAGE = `https://github.com/${FORK_SLUG}#readme`
const REQUIRED_FORK_FILES = ['CHANGELOG.fork.md', 'CREDITS.md', 'SECURITY.md']

const SEMVER_RE = /^(\d+\.\d+\.\d+)(?:-plus\.(\d+))?/

export function computeForkVersion(currentVersion, upstreamVersion, bumpFork = false) {
  const upMatch = SEMVER_RE.exec(String(upstreamVersion ?? '').trim())
  if (!upMatch) throw new Error(`Invalid upstream version: ${upstreamVersion}`)
  const upBase = upMatch[1]

  const curMatch = SEMVER_RE.exec(String(currentVersion ?? '').trim())
  const curBase = curMatch?.[1] ?? ''
  const curRev = curMatch?.[2] ? Number.parseInt(curMatch[2], 10) : 0

  if (curBase !== upBase) {
    return `${upBase}-plus.1`
  }
  const nextRev = bumpFork ? Math.max(1, curRev + 1) : Math.max(1, curRev)
  return `${upBase}-plus.${nextRev}`
}

function readUpstreamPackageVersion(cwd) {
  const raw = execFileSync('git', ['show', 'upstream/main:package.json'], { cwd, encoding: 'utf8' })
  return JSON.parse(raw).version
}

function writeJsonPreservingNewline(filePath, obj) {
  writeFileSync(filePath, JSON.stringify(obj, null, 2) + '\n', 'utf8')
}

export function ensureForkFiles(files) {
  const list = Array.isArray(files) ? [...files] : []
  let insertAt = list.indexOf('CHANGELOG.md')
  insertAt = insertAt !== -1 ? insertAt + 1 : list.length
  for (const entry of REQUIRED_FORK_FILES) {
    if (!list.includes(entry)) {
      list.splice(insertAt, 0, entry)
      insertAt++
    }
  }
  return list
}

export function applyForkMetadata(cwd, { upstreamVersion, currentVersion, bumpFork = false, forkPackagePath } = {}) {
  const pkgPath = resolve(cwd, 'package.json')
  const lockPath = resolve(cwd, 'package-lock.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  const baseUpstream = upstreamVersion ?? readUpstreamPackageVersion(cwd)
  const effectiveCurrent = currentVersion ?? pkg.version
  const nextVersion = computeForkVersion(effectiveCurrent, baseUpstream, bumpFork)

  if (forkPackagePath && existsSync(forkPackagePath)) {
    const forkPkg = JSON.parse(readFileSync(forkPackagePath, 'utf8'))
    if (forkPkg.dshGo !== undefined) pkg.dshGo = forkPkg.dshGo
  }

  pkg.version = nextVersion
  pkg.files = ensureForkFiles(pkg.files)
  pkg.repository = { type: 'git', url: FORK_REPO_URL }
  pkg.bugs = { url: FORK_BUGS_URL }
  pkg.homepage = FORK_HOMEPAGE
  writeJsonPreservingNewline(pkgPath, pkg)

  if (existsSync(lockPath)) {
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
    lock.version = nextVersion
    if (lock.packages && lock.packages['']) {
      lock.packages[''].version = nextVersion
    }
    writeJsonPreservingNewline(lockPath, lock)
  }

  return { upstreamVersion: baseUpstream, forkVersion: nextVersion }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2)
  const bumpFork = args.includes('--bump-fork')
  const upIdx = args.indexOf('--upstream-version')
  const curIdx = args.indexOf('--current-version')
  const forkIdx = args.indexOf('--fork-package')
  const upstreamVersion = upIdx !== -1 ? args[upIdx + 1] : undefined
  const currentVersion = curIdx !== -1 ? args[curIdx + 1] : undefined
  const forkPackagePath = forkIdx !== -1 ? args[forkIdx + 1] : undefined
  const res = applyForkMetadata(process.cwd(), { upstreamVersion, currentVersion, bumpFork, forkPackagePath })
  console.log(JSON.stringify(res))
}
