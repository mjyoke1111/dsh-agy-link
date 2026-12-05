import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, realpath, rm, stat, utimes } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { writeFileAtomic, writeFileAtomicSync } from '../../common/atomic-write.ts'
import { readJsonCached, statSafe } from '../../common/fast-io.ts'
import type { EcosystemSyncReport } from '../../common/ecosystem-types.ts'
import type { ManagedAccount } from '../../common/pool-types.ts'
import { isInternalBridgeKey } from './inventory.ts'

const SENSITIVE_NAME_RE = /^(?:\.env(?:\.|$)|antigravity-oauth-token(?:\.bak)?$|\.primary-credential\.json$|id_rsa$|id_ed25519$)|(?:\.pem|\.key)$/i
const SYNC_SUBDIRS = ['plugins', 'skills', 'rules', 'agents'] as const
const CONFIG_ALLOWLIST_FILES = ['plugins.json', 'skills.json', 'hooks.json', 'GEMINI.md', 'AGENTS.md'] as const
const GEMINI_ROOT_ALLOWLIST_FILES = ['GEMINI.md', 'AGENTS.md'] as const
const SKIP_DIR_NAMES = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', '.pytest_cache', '.mypy_cache'])
const SKIP_FILE_NAMES = new Set(['.DS_Store', 'Thumbs.db'])
const RACY_MTIME_WINDOW_MS = 2_000

interface StatLike { size: number; mtimeMs: number; atime: Date; mtime: Date; isFile(): boolean }
type SyncOpts = { primaryHome: string; accounts: readonly ManagedAccount[]; log?: (msg: string) => void }
type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const parseJsonObj = (raw: string): Obj | null => { try { const p = JSON.parse(raw); return isObj(p) ? p : null } catch { return null } }
const readJsonObjSafe = (file: string): Obj | null => { const v = readJsonCached<unknown>(file, null); return isObj(v) ? v : null }
const readJsonObjSafeAsync = async (file: string): Promise<Obj | null> => { try { return parseJsonObj(await readFile(file, 'utf8')) } catch { return null } }

function isInsideRoot(target: string, root: string): boolean {
  const t = process.platform === 'win32' ? target.toLowerCase() : target
  const r = process.platform === 'win32' ? root.toLowerCase() : root
  return t === r || t.startsWith(r.endsWith(sep) ? r : r + sep)
}

function canSkipByStat(src: StatLike, dst: StatLike | null, now = Date.now()): boolean {
  return dst !== null && dst.isFile() && dst.size === src.size && Math.abs(dst.mtimeMs - src.mtimeMs) < 1 && now - src.mtimeMs > RACY_MTIME_WINDOW_MS
}

function buildMergedMcpJson(primaryObj: Obj | null, targetObj: Obj | null): string | null {
  if (!primaryObj) return null
  const pServers = isObj(primaryObj.mcpServers) ? primaryObj.mcpServers : {}
  const target = targetObj ?? {}
  const tServers = isObj(target.mcpServers) ? target.mcpServers : {}
  const next: Obj = {}
  for (const [k, v] of Object.entries(pServers)) if (!isInternalBridgeKey(k)) next[k] = v
  for (const [k, v] of Object.entries(tServers)) if (isInternalBridgeKey(k)) next[k] = v
  return JSON.stringify({ ...target, mcpServers: next }, null, 2)
}

function buildMergedPluginsJson(primaryObj: Obj | null, targetObj: Obj | null): string | null {
  return primaryObj && isObj(primaryObj.plugins) ? JSON.stringify({ ...(targetObj ?? {}), plugins: primaryObj.plugins }, null, 2) : null
}

function writeIfChanged(dstFile: string, content: Buffer | string, srcStat?: StatLike, mode = 0o644): boolean {
  const dstStat = statSafe(dstFile)
  if (srcStat && canSkipByStat(srcStat, dstStat)) return false
  const nextBuf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content
  if (dstStat?.isFile()) {
    try {
      if (readFileSync(dstFile).equals(nextBuf)) {
        if (srcStat) try { utimesSync(dstFile, srcStat.atime, srcStat.mtime) } catch {}
        return false
      }
    } catch {}
  }
  mkdirSync(dirname(dstFile), { recursive: true })
  writeFileAtomicSync(dstFile, nextBuf, mode)
  if (srcStat) try { utimesSync(dstFile, srcStat.atime, srcStat.mtime) } catch {}
  return true
}

async function writeIfChangedAsync(dstFile: string, readContent: () => Promise<Buffer | string>, srcStat?: StatLike, mode = 0o644): Promise<boolean> {
  if (srcStat) {
    try { if (canSkipByStat(srcStat, await stat(dstFile))) return false } catch {}
  }
  const raw = await readContent()
  const nextBuf = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw
  try {
    if ((await readFile(dstFile)).equals(nextBuf)) {
      if (srcStat) try { await utimes(dstFile, srcStat.atime, srcStat.mtime) } catch {}
      return false
    }
  } catch {}
  await mkdir(dirname(dstFile), { recursive: true })
  await writeFileAtomic(dstFile, nextBuf, mode)
  if (srcStat) try { await utimes(dstFile, srcStat.atime, srcStat.mtime) } catch {}
  return true
}

function mirrorDirectory(srcDir: string, dstDir: string, primaryRealRoot: string, c: { copied: number; removed: number }): void {
  mkdirSync(dstDir, { recursive: true })
  const expected = new Set<string>()
  for (const ent of readdirSync(srcDir, { withFileTypes: true })) {
    if (SENSITIVE_NAME_RE.test(ent.name)) continue
    const srcPath = join(srcDir, ent.name), dstPath = join(dstDir, ent.name)
    let isDir = ent.isDirectory(), isFile = ent.isFile()
    if (ent.isSymbolicLink()) {
      try {
        const real = realpathSync(srcPath)
        if (!isInsideRoot(real, primaryRealRoot)) continue
        const st = lstatSync(real); isDir = st.isDirectory(); isFile = st.isFile()
      } catch { continue }
    }
    if (isDir) {
      if (!SKIP_DIR_NAMES.has(ent.name)) { expected.add(ent.name); mirrorDirectory(srcPath, dstPath, primaryRealRoot, c) }
    } else if (isFile && !SKIP_FILE_NAMES.has(ent.name)) {
      expected.add(ent.name)
      const srcStat = statSafe(srcPath)
      if (!srcStat || canSkipByStat(srcStat, statSafe(dstPath))) continue
      if (writeIfChanged(dstPath, readFileSync(srcPath), srcStat)) c.copied++
    }
  }
  for (const ex of readdirSync(dstDir, { withFileTypes: true })) {
    if (!expected.has(ex.name)) { rmSync(join(dstDir, ex.name), { recursive: true, force: true }); c.removed++ }
  }
}

async function mirrorDirectoryAsync(srcDir: string, dstDir: string, primaryRealRoot: string, c: { copied: number; removed: number }): Promise<void> {
  await mkdir(dstDir, { recursive: true })
  const expected = new Set<string>()
  for (const ent of await readdir(srcDir, { withFileTypes: true })) {
    if (SENSITIVE_NAME_RE.test(ent.name)) continue
    const srcPath = join(srcDir, ent.name), dstPath = join(dstDir, ent.name)
    let isDir = ent.isDirectory(), isFile = ent.isFile()
    if (ent.isSymbolicLink()) {
      try {
        const real = await realpath(srcPath)
        if (!isInsideRoot(real, primaryRealRoot)) continue
        const st = await lstat(real); isDir = st.isDirectory(); isFile = st.isFile()
      } catch { continue }
    }
    if (isDir) {
      if (!SKIP_DIR_NAMES.has(ent.name)) { expected.add(ent.name); await mirrorDirectoryAsync(srcPath, dstPath, primaryRealRoot, c) }
    } else if (isFile && !SKIP_FILE_NAMES.has(ent.name)) {
      expected.add(ent.name)
      try {
        const srcStat = await stat(srcPath)
        if (await writeIfChangedAsync(dstPath, () => readFile(srcPath), srcStat)) c.copied++
      } catch {}
    }
  }
  for (const ex of await readdir(dstDir, { withFileTypes: true })) {
    if (!expected.has(ex.name)) { await rm(join(dstDir, ex.name), { recursive: true, force: true }); c.removed++ }
  }
}

function syncOneAccount(primaryHome: string, primaryRealRoot: string, acc: ManagedAccount): { copied: number; removed: number } {
  const pCfg = join(primaryHome, '.gemini', 'config'), tGem = join(acc.dir, '.gemini'), tCfg = join(tGem, 'config')
  mkdirSync(tCfg, { recursive: true })
  const c = { copied: 0, removed: 0 }
  for (const sub of SYNC_SUBDIRS) {
    const srcDir = join(pCfg, sub)
    try { if (lstatSync(srcDir).isDirectory()) mirrorDirectory(srcDir, join(tCfg, sub), primaryRealRoot, c) } catch {}
  }
  for (const [sb, db, list] of [[pCfg, tCfg, CONFIG_ALLOWLIST_FILES], [join(primaryHome, '.gemini'), tGem, GEMINI_ROOT_ALLOWLIST_FILES]] as const) {
    for (const f of list) {
      if (SENSITIVE_NAME_RE.test(f)) continue
      const src = join(sb, f)
      try { const st = lstatSync(src); if (st.isFile() && writeIfChanged(join(db, f), readFileSync(src), st)) c.copied++ } catch {}
    }
  }
  const mcpOut = buildMergedMcpJson(readJsonObjSafe(join(pCfg, 'mcp_config.json')), readJsonObjSafe(join(tCfg, 'mcp_config.json')))
  if (mcpOut !== null && writeIfChanged(join(tCfg, 'mcp_config.json'), mcpOut)) c.copied++
  const cfgOut = buildMergedPluginsJson(readJsonObjSafe(join(pCfg, 'config.json')), readJsonObjSafe(join(tCfg, 'config.json')))
  if (cfgOut !== null && writeIfChanged(join(tCfg, 'config.json'), cfgOut)) c.copied++
  return c
}

async function syncOneAccountAsync(primaryHome: string, primaryRealRoot: string, acc: ManagedAccount): Promise<{ copied: number; removed: number }> {
  const pCfg = join(primaryHome, '.gemini', 'config'), tGem = join(acc.dir, '.gemini'), tCfg = join(tGem, 'config')
  await mkdir(tCfg, { recursive: true })
  const c = { copied: 0, removed: 0 }
  for (const sub of SYNC_SUBDIRS) {
    const srcDir = join(pCfg, sub)
    try { if ((await lstat(srcDir)).isDirectory()) await mirrorDirectoryAsync(srcDir, join(tCfg, sub), primaryRealRoot, c) } catch {}
  }
  for (const [sb, db, list] of [[pCfg, tCfg, CONFIG_ALLOWLIST_FILES], [join(primaryHome, '.gemini'), tGem, GEMINI_ROOT_ALLOWLIST_FILES]] as const) {
    for (const f of list) {
      if (SENSITIVE_NAME_RE.test(f)) continue
      const src = join(sb, f)
      try { const st = await lstat(src); if (st.isFile() && await writeIfChangedAsync(join(db, f), () => readFile(src), st)) c.copied++ } catch {}
    }
  }
  const mcpOut = buildMergedMcpJson(await readJsonObjSafeAsync(join(pCfg, 'mcp_config.json')), await readJsonObjSafeAsync(join(tCfg, 'mcp_config.json')))
  if (mcpOut !== null && await writeIfChangedAsync(join(tCfg, 'mcp_config.json'), async () => mcpOut)) c.copied++
  const cfgOut = buildMergedPluginsJson(await readJsonObjSafeAsync(join(pCfg, 'config.json')), await readJsonObjSafeAsync(join(tCfg, 'config.json')))
  if (cfgOut !== null && await writeIfChangedAsync(join(tCfg, 'config.json'), async () => cfgOut)) c.copied++
  return c
}

const isSkippable = (acc: ManagedAccount, primaryResolved: string, hasPrimary: boolean): boolean =>
  !acc.dir || !!acc.systemHome || resolve(acc.dir) === primaryResolved || !hasPrimary

export function syncEcosystemToPool({ primaryHome, accounts, log }: SyncOpts): EcosystemSyncReport {
  const syncedAccounts: string[] = [], skippedAccounts: string[] = [], errors: Array<{ accountId: string; error: string }> = []
  let copiedFiles = 0, removedFiles = 0
  const primaryResolved = resolve(primaryHome)
  let primaryRealRoot = primaryResolved
  try { primaryRealRoot = realpathSync(primaryResolved) } catch {}
  const hasPrimary = statSafe(join(primaryHome, '.gemini', 'config')) !== null
  for (const acc of accounts) {
    if (isSkippable(acc, primaryResolved, hasPrimary)) { skippedAccounts.push(acc.id); continue }
    try {
      const c = syncOneAccount(primaryHome, primaryRealRoot, acc)
      copiedFiles += c.copied; removedFiles += c.removed; syncedAccounts.push(acc.id)
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      errors.push({ accountId: acc.id, error }); log?.(`ecosystem sync failed for ${acc.id}: ${error}`)
    }
  }
  return { primaryHome, syncedAccounts, skippedAccounts, copiedFiles, removedFiles, errors, syncedAt: Date.now() }
}

export async function syncEcosystemToPoolAsync({ primaryHome, accounts, log }: SyncOpts): Promise<EcosystemSyncReport> {
  const syncedAccounts: string[] = [], skippedAccounts: string[] = [], errors: Array<{ accountId: string; error: string }> = []
  let copiedFiles = 0, removedFiles = 0
  const primaryResolved = resolve(primaryHome)
  let primaryRealRoot = primaryResolved
  try { primaryRealRoot = await realpath(primaryResolved) } catch {}
  let hasPrimary = false
  try { await lstat(join(primaryHome, '.gemini', 'config')); hasPrimary = true } catch {}
  for (const acc of accounts) {
    if (isSkippable(acc, primaryResolved, hasPrimary)) { skippedAccounts.push(acc.id); continue }
    try {
      const c = await syncOneAccountAsync(primaryHome, primaryRealRoot, acc)
      copiedFiles += c.copied; removedFiles += c.removed; syncedAccounts.push(acc.id)
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      errors.push({ accountId: acc.id, error }); log?.(`ecosystem sync failed for ${acc.id}: ${error}`)
    }
  }
  return { primaryHome, syncedAccounts, skippedAccounts, copiedFiles, removedFiles, errors, syncedAt: Date.now() }
}
