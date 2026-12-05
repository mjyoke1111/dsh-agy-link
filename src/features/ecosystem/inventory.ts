import { readdirSync, readFileSync, type Stats } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { readJsonCached, statSafe } from '../../common/fast-io.ts'
import type { EcosystemAgent, EcosystemMcpServer, EcosystemPlugin, EcosystemRule, EcosystemSkill, EcosystemSnapshot, EcosystemSource } from '../../common/ecosystem-types.ts'

interface WatchList { paths: string[]; mtimes: number[]; sizes: number[] }
interface CachedSnap { roots: WatchList; leaves: WatchList; leafCheckedAt: number; snap: Omit<EcosystemSnapshot, 'syncedAccountCount' | 'lastSyncAt'> }

const SNAP_CACHE = new Map<string, CachedSnap>()
const MAX_SNAP_CACHE = 64
const LEAF_RECHECK_MS = 250
const MANIFEST_RELS = ['plugin.json', join('.antigravity-plugin', 'plugin.json'), join('.gemini-plugin', 'plugin.json')] as const
const WS_AGENT_DIRS = ['.agents', '.agent', '_agents', '_agent'] as const

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const readJsonObj = (file: string): Record<string, unknown> | null => { const v = readJsonCached<unknown>(file, null); return isObj(v) ? v : null }
const unquote = (s: string): string => { const t = s.trim(); return (t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")) ? t.slice(1, -1) : t }
const trimStr = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined)
const listNames = (dir: string): Set<string> => { try { return new Set(readdirSync(dir)) } catch { return new Set() } }

function pushWatch(w: WatchList, p: string, st: Stats | null): Stats | null {
  w.paths.push(p); w.mtimes.push(st ? st.mtimeMs : -1); w.sizes.push(st ? st.size : -1)
  return st
}
const watchAlways = (w: WatchList, p: string): Stats | null => pushWatch(w, p, statSafe(p))
const watchIfExists = (w: WatchList, p: string): Stats | null => { const st = statSafe(p); return st ? pushWatch(w, p, st) : null }

function watchValid(w: WatchList): boolean {
  for (let i = 0; i < w.paths.length; i++) {
    const st = statSafe(w.paths[i]!)
    if (st ? (st.mtimeMs !== w.mtimes[i] || st.size !== w.sizes[i]) : w.mtimes[i] !== -1) return false
  }
  return true
}

export function invalidateEcosystemCache(primaryHome?: string): void {
  if (!primaryHome) { SNAP_CACHE.clear(); return }
  const prefix = `${primaryHome}\0`
  for (const k of SNAP_CACHE.keys()) if (k.startsWith(prefix)) SNAP_CACHE.delete(k)
}

export function parseMarkdownFrontmatter(text: string): { name?: string; description?: string } {
  if (!text.startsWith('---')) return {}
  const match = text.slice(0, 8192).match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!match?.[1]) return {}
  const out: { name?: string; description?: string } = {}
  let key: 'name' | 'description' | null = null
  const buf: string[] = []
  const flush = () => {
    if (key && buf.length) { const j = buf.join(' ').trim(); if (j) out[key] = j }
    key = null; buf.length = 0
  }
  for (const line of match[1].split(/\r?\n/)) {
    const kv = !line.startsWith(' ') && !line.startsWith('\t') ? line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/) : null
    if (kv) {
      flush()
      const k = kv[1], v = (kv[2] ?? '').trim()
      if (k === 'name' || k === 'description') {
        if (v === '>' || v === '>-' || v === '|' || v === '|-') key = k
        else if (v) out[k] = unquote(v)
      }
    } else if (key && /^\s+/.test(line)) { const t = line.trim(); if (t) buf.push(t) }
  }
  flush()
  return out
}

function redactUrlCredentials(rawUrl: string): string {
  try {
    const u = new URL(rawUrl)
    if (!u.username && !u.password) return rawUrl
    u.username = ''; u.password = ''
    return u.toString()
  } catch { return rawUrl }
}

export const isInternalBridgeKey = (name: string): boolean => name === 'dsh-tools' || name.startsWith('dsh-tools-')

function readMcpFile(roots: WatchList, file: string, source: EcosystemSource, out: EcosystemMcpServer[], pluginName?: string): void {
  if (!watchIfExists(roots, file)?.isFile()) return
  const doc = readJsonObj(file)
  if (!doc || !isObj(doc.mcpServers)) return
  for (const [name, raw] of Object.entries(doc.mcpServers)) {
    if (isInternalBridgeKey(name) || !isObj(raw)) continue
    const rawUrl = typeof raw.url === 'string' ? raw.url : (typeof raw.serverUrl === 'string' ? raw.serverUrl : '')
    const transport: 'stdio' | 'http' = rawUrl ? 'http' : 'stdio'
    const cmd = [typeof raw.command === 'string' ? raw.command : '', ...(Array.isArray(raw.args) ? raw.args.map(String) : [])].filter(Boolean).join(' ')
    out.push({ name, transport, target: (transport === 'http' ? redactUrlCredentials(rawUrl) : cmd) || '(unconfigured)', disabled: raw.disabled === true, source, ...(pluginName ? { pluginName } : {}) })
  }
}

function scanSkillsDir(roots: WatchList, leaves: WatchList, dir: string, source: EcosystemSource, out: EcosystemSkill[], pluginName?: string): number {
  if (!watchIfExists(roots, dir)?.isDirectory()) return 0
  let count = 0
  try {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue
      const skillFile = join(dir, ent.name, 'SKILL.md')
      const st = statSafe(skillFile)
      if (!st?.isFile()) { watchIfExists(leaves, join(dir, ent.name)); continue }
      pushWatch(leaves, skillFile, st)
      count++
      try {
        const meta = parseMarkdownFrontmatter(readFileSync(skillFile, 'utf8'))
        out.push({ name: meta.name || ent.name, description: meta.description || '', source, ...(pluginName ? { pluginName } : {}), path: skillFile })
      } catch {}
    }
  } catch {}
  return count
}

function addRuleFile(w: WatchList, file: string, source: EcosystemSource, out: EcosystemRule[], seen: Set<string>, pluginName?: string): boolean {
  const resolved = resolve(file), st = watchIfExists(w, resolved)
  if (!st?.isFile() || seen.has(resolved)) return false
  seen.add(resolved)
  out.push({ name: basename(resolved), path: resolved, bytes: st.size, source, ...(pluginName ? { pluginName } : {}) })
  return true
}

function scanRulesDir(roots: WatchList, leaves: WatchList, dir: string, source: EcosystemSource, out: EcosystemRule[], seen: Set<string>, pluginName?: string): number {
  if (!watchIfExists(roots, dir)?.isDirectory()) return 0
  let count = 0
  try {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if ((ent.isFile() || ent.isSymbolicLink()) && extname(ent.name).toLowerCase() === '.md' && addRuleFile(leaves, join(dir, ent.name), source, out, seen, pluginName)) count++
    }
  } catch {}
  return count
}

function scanPluginsRoot(roots: WatchList, leaves: WatchList, pluginsDir: string, source: 'global' | 'workspace', pluginsConfig: Record<string, unknown>, out: { plugins: EcosystemPlugin[]; mcpServers: EcosystemMcpServer[]; skills: EcosystemSkill[]; rules: EcosystemRule[]; seenRulePaths: Set<string> }): void {
  if (!watchIfExists(roots, pluginsDir)?.isDirectory()) return
  try {
    for (const ent of readdirSync(pluginsDir, { withFileTypes: true })) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue
      const pluginDir = join(pluginsDir, ent.name)
      watchIfExists(roots, pluginDir)
      let manifest: Record<string, unknown> | null = null
      for (const rel of MANIFEST_RELS) {
        const mp = join(pluginDir, rel)
        if (watchIfExists(roots, mp)?.isFile()) { manifest = readJsonObj(mp); if (manifest) break }
      }
      if (!manifest) continue
      const cfgEntry = pluginsConfig[ent.name]
      const cfgEnabled = isObj(cfgEntry) ? cfgEntry.enabled : undefined
      const enabled = typeof cfgEnabled === 'boolean' ? cfgEnabled : manifest.disabled !== true
      const mcpPath = join(pluginDir, 'mcp_config.json')
      const hasMcp = !!watchIfExists(roots, mcpPath)?.isFile(), hasHooks = !!watchIfExists(roots, join(pluginDir, 'hooks.json'))?.isFile()
      const skillList: EcosystemSkill[] = [], ruleList: EcosystemRule[] = []
      const skillCount = scanSkillsDir(roots, leaves, join(pluginDir, 'skills'), 'plugin', skillList, ent.name)
      const ruleCount = scanRulesDir(roots, leaves, join(pluginDir, 'rules'), 'plugin', ruleList, new Set(), ent.name)
      const description = trimStr(manifest.description), version = trimStr(manifest.version)
      out.plugins.push({ id: ent.name, name: trimStr(manifest.name) ?? ent.name, enabled, ...(description ? { description } : {}), ...(version ? { version } : {}), source, hasMcp, hasHooks, skillCount, ruleCount, path: pluginDir })
      if (enabled) {
        out.skills.push(...skillList)
        for (const r of ruleList) if (!out.seenRulePaths.has(r.path)) { out.seenRulePaths.add(r.path); out.rules.push(r) }
        if (hasMcp) readMcpFile(roots, mcpPath, 'plugin', out.mcpServers, ent.name)
      }
    }
  } catch {}
}

function scanAgentsDir(roots: WatchList, leaves: WatchList, dir: string, source: 'global' | 'workspace', out: EcosystemAgent[]): void {
  if (!watchIfExists(roots, dir)?.isDirectory()) return
  try {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = ent.isFile() && extname(ent.name).toLowerCase() === '.md' ? join(dir, ent.name) : ent.isDirectory() ? join(dir, ent.name, 'agent.md') : ''
      if (!p) continue
      const st = statSafe(p)
      if (!st?.isFile()) { if (ent.isDirectory()) watchIfExists(leaves, join(dir, ent.name)); continue }
      pushWatch(leaves, p, st)
      try {
        const meta = parseMarkdownFrontmatter(readFileSync(p, 'utf8'))
        out.push({ name: meta.name || (ent.isFile() ? ent.name.replace(/\.md$/i, '') : ent.name), description: meta.description || '', source, path: p })
      } catch {}
    }
  } catch {}
}

const cloneSnap = (snap: CachedSnap['snap'], syncedAccountCount?: number, lastSyncAt?: number | null): EcosystemSnapshot => ({
  ...snap,
  plugins: snap.plugins.slice(), mcpServers: snap.mcpServers.slice(),
  skills: snap.skills.slice(), rules: snap.rules.slice(), agents: snap.agents.slice(),
  syncedAccountCount: syncedAccountCount ?? 0, lastSyncAt: lastSyncAt ?? null,
})

export function inspectEcosystem(opts: { primaryHome: string; workspaceRoot?: string; syncedAccountCount?: number; lastSyncAt?: number | null }): EcosystemSnapshot {
  const wsRoot = opts.workspaceRoot?.trim() || ''
  const cacheKey = `${opts.primaryHome}\0${wsRoot}`
  const hit = SNAP_CACHE.get(cacheKey)
  if (hit && watchValid(hit.roots)) {
    const now = Date.now()
    if (now - hit.leafCheckedAt < LEAF_RECHECK_MS || watchValid(hit.leaves)) {
      if (now - hit.leafCheckedAt >= LEAF_RECHECK_MS) hit.leafCheckedAt = now
      return cloneSnap(hit.snap, opts.syncedAccountCount, opts.lastSyncAt)
    }
  }
  const roots: WatchList = { paths: [], mtimes: [], sizes: [] }, leaves: WatchList = { paths: [], mtimes: [], sizes: [] }
  const state = { plugins: [] as EcosystemPlugin[], mcpServers: [] as EcosystemMcpServer[], skills: [] as EcosystemSkill[], rules: [] as EcosystemRule[], seenRulePaths: new Set<string>() }
  const agents: EcosystemAgent[] = []
  let pluginsConfig: Record<string, unknown> = {}

  const homeSt = watchAlways(roots, opts.primaryHome)
  const homeEntries = homeSt?.isDirectory() ? listNames(opts.primaryHome) : new Set<string>()
  const geminiDir = join(opts.primaryHome, '.gemini')
  if (homeEntries.has('.gemini') && watchIfExists(roots, geminiDir)?.isDirectory()) {
    const gemEntries = listNames(geminiDir), configDir = join(geminiDir, 'config')
    if (gemEntries.has('config') && watchIfExists(roots, configDir)?.isDirectory()) {
      const cfgEntries = listNames(configDir)
      if (cfgEntries.has('config.json')) {
        const cfgPath = join(configDir, 'config.json')
        if (watchIfExists(roots, cfgPath)?.isFile()) { const d = readJsonObj(cfgPath); if (d && isObj(d.plugins)) pluginsConfig = d.plugins }
      }
      if (cfgEntries.has('mcp_config.json')) readMcpFile(roots, join(configDir, 'mcp_config.json'), 'global', state.mcpServers)
      if (cfgEntries.has('plugins')) scanPluginsRoot(roots, leaves, join(configDir, 'plugins'), 'global', pluginsConfig, state)
      if (cfgEntries.has('skills')) scanSkillsDir(roots, leaves, join(configDir, 'skills'), 'global', state.skills)
      if (cfgEntries.has('rules')) scanRulesDir(roots, leaves, join(configDir, 'rules'), 'global', state.rules, state.seenRulePaths)
      if (cfgEntries.has('GEMINI.md')) addRuleFile(roots, join(configDir, 'GEMINI.md'), 'global', state.rules, state.seenRulePaths)
      if (cfgEntries.has('AGENTS.md')) addRuleFile(roots, join(configDir, 'AGENTS.md'), 'global', state.rules, state.seenRulePaths)
      if (cfgEntries.has('agents')) scanAgentsDir(roots, leaves, join(configDir, 'agents'), 'global', agents)
    }
    if (gemEntries.has('GEMINI.md')) addRuleFile(roots, join(geminiDir, 'GEMINI.md'), 'global', state.rules, state.seenRulePaths)
    if (gemEntries.has('AGENTS.md')) addRuleFile(roots, join(geminiDir, 'AGENTS.md'), 'global', state.rules, state.seenRulePaths)
  }

  const sameAsHome = wsRoot === opts.primaryHome
  const wsSt = wsRoot ? (sameAsHome ? homeSt : watchAlways(roots, wsRoot)) : null
  if (wsRoot && wsSt?.isDirectory()) {
    const wsEntries = sameAsHome ? homeEntries : listNames(wsRoot)
    if (wsEntries.has('.mcp.json')) readMcpFile(roots, join(wsRoot, '.mcp.json'), 'workspace', state.mcpServers)
    if (wsEntries.has('GEMINI.md')) addRuleFile(roots, join(wsRoot, 'GEMINI.md'), 'workspace', state.rules, state.seenRulePaths)
    if (wsEntries.has('AGENTS.md')) addRuleFile(roots, join(wsRoot, 'AGENTS.md'), 'workspace', state.rules, state.seenRulePaths)
    for (const dirName of WS_AGENT_DIRS) {
      if (!wsEntries.has(dirName)) continue
      const base = join(wsRoot, dirName)
      if (!watchIfExists(roots, base)?.isDirectory()) continue
      const baseEntries = listNames(base)
      if (baseEntries.has('plugins')) scanPluginsRoot(roots, leaves, join(base, 'plugins'), 'workspace', pluginsConfig, state)
      if (baseEntries.has('skills')) scanSkillsDir(roots, leaves, join(base, 'skills'), 'workspace', state.skills)
      if (baseEntries.has('rules')) scanRulesDir(roots, leaves, join(base, 'rules'), 'workspace', state.rules, state.seenRulePaths)
      if (baseEntries.has('agents')) scanAgentsDir(roots, leaves, join(base, 'agents'), 'workspace', agents)
    }
  }

  const snap: CachedSnap['snap'] = {
    primaryHome: opts.primaryHome,
    ...(wsRoot ? { workspaceRoot: wsRoot, workspaceRoots: [wsRoot] } : {}),
    plugins: state.plugins, mcpServers: state.mcpServers, skills: state.skills, rules: state.rules, agents,
  }
  if (SNAP_CACHE.size >= MAX_SNAP_CACHE && !SNAP_CACHE.has(cacheKey)) {
    const first = SNAP_CACHE.keys().next().value
    if (first !== undefined) SNAP_CACHE.delete(first)
  }
  SNAP_CACHE.set(cacheKey, { roots, leaves, leafCheckedAt: Date.now(), snap })
  return cloneSnap(snap, opts.syncedAccountCount, opts.lastSyncAt)
}
