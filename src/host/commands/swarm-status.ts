import { readdirSync, readFileSync, type Stats } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { readHeadBytes, statSafe } from '../../common/fast-io.ts'
import { defaultPoolDir } from '../../domain/accounts/paths.ts'
import { err, ok, type CommandContext, type CommandDeps } from './shared.ts'

export type SwarmViewMode = 'status' | 'board'
export type SwarmWorkerStatus = 'working' | 'waiting' | 'done' | 'idle' | 'finished'
export interface SwarmStatusCounts { total: number; working: number; waiting: number; done: number; idle: number; finished: number }
export interface SwarmBoardPost { at: string; who: string; text: string }
export interface SwarmWorkerSnapshot { id: string; name: string; coordId: string; status: SwarmWorkerStatus; mtimeMs: number; steps: number; waiting: boolean; lastAction: string; lastPost: string; stepSummary: string }
export interface SwarmSnapshot { id: string; title: string; counts: SwarmStatusCounts; workers: SwarmWorkerSnapshot[]; posts: SwarmBoardPost[]; latestActivityMs: number; latestActivityAt: string }
export interface SwarmCollectOptions { homes?: readonly string[]; windowMinutes?: number; all?: boolean; now?: () => number }
export interface SwarmStatusOptions extends SwarmCollectOptions { mode?: SwarmViewMode; json?: boolean }
export interface SwarmStatusResult { ok: boolean; text: string }
export interface ParsedSwarmArgs { mode: SwarmViewMode; windowMinutes?: number; all: boolean; json: boolean }
export interface SwarmJsonPayload { ok: true; mode: SwarmViewMode; windowMinutes: number; all: boolean; generatedAt: string; swarms: SwarmSnapshot[] }

interface RawWorkerRecord extends Omit<SwarmWorkerSnapshot, 'status'> { posts: SwarmBoardPost[] }
interface CoordinatorMeta { title: string; killed: Set<string>; posts: SwarmBoardPost[] }
interface TranscriptEntry { type?: unknown; content?: unknown; created_at?: unknown; tool_calls?: unknown }
interface ToolCallEntry { name?: unknown; args?: Record<string, unknown> }
interface CoordRef { path: string; st: Stats }

const DEFAULT_WINDOW = 90, MAX_WINDOW = 7 * 24 * 60, IDLE_MS = 180_000, HEAD_PROBE = 512, HEAD_FULL = 4096, MAX_CACHE = 512
const STATUS_ORDER: readonly SwarmWorkerStatus[] = ['working', 'waiting', 'done', 'idle', 'finished']
const STATUS_BADGE: Record<SwarmWorkerStatus, string> = { working: 'WORKING', waiting: 'WAITING', done: 'DONE (waiting)', idle: 'IDLE', finished: 'FINISHED' }
const LOG_SUFFIX = join('.system_generated', 'logs'), COMPACT_REL = join(LOG_SUFFIX, 'transcript.jsonl')
const workerCache = new Map<string, { mtimeMs: number; size: number; worker: RawWorkerRecord }>()
const coordCache = new Map<string, { mtimeMs: number; size: number; meta: CoordinatorMeta }>()
const brainCache = new Map<string, { mtimeMs: number; active: Map<string, string>; nonSwarm: Set<string> }>()
const postTimeCache = new Map<string, string>()

function setBounded<V>(m: Map<string, V>, k: string, v: V): void {
  if (m.size >= MAX_CACHE && !m.has(k)) { const first = m.keys().next().value; if (first !== undefined) m.delete(first) }
  m.set(k, v)
}

export function unquoteSwarmArg(value: unknown): string {
  if (typeof value !== 'string') return ''
  const s = value.trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    try { const p = JSON.parse(s); if (typeof p === 'string') return p } catch {}
    return s.slice(1, -1)
  }
  return s
}

export function formatSwarmAge(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000))
  if (sec < 60) return `${sec}s ago`
  const m = Math.floor(sec / 60), s = sec % 60
  return m < 60 ? `${m}m${s > 0 ? `${s}s` : ''} ago` : `${Math.floor(m / 60)}h${m % 60}m ago`
}

const clampWindow = (raw: number | undefined): number => raw === undefined || !Number.isFinite(raw) ? DEFAULT_WINDOW : Math.min(MAX_WINDOW, Math.max(1, Math.floor(raw)))

function parseSwarmFlags(tokens: readonly string[], mode: SwarmViewMode): ParsedSwarmArgs | null {
  let windowMinutes: number | undefined, all = false, json = false
  for (const rawTok of tokens) {
    const tok = rawTok.trim().toLowerCase()
    if (!tok) continue
    if (tok === '--all') all = true
    else if (tok === '--json') json = true
    else if (/^\d+$/.test(tok) && windowMinutes === undefined) { const mins = Number.parseInt(tok, 10); if (Number.isFinite(mins) && mins > 0) windowMinutes = mins }
    else return null
  }
  return { mode, all, json, ...(windowMinutes !== undefined ? { windowMinutes } : {}) }
}

export function parseSwarmSubcommand(raw: string): ParsedSwarmArgs | null {
  const tokens = raw.trim().split(/\s+/).filter(Boolean), first = tokens[0]?.toLowerCase()
  return first === 'status' || first === 'board' ? parseSwarmFlags(tokens.slice(1), first) : null
}

export function resolveSwarmHomes(deps?: Pick<CommandDeps, 'pool'>): string[] {
  const homes: string[] = []
  const add = (v: unknown): void => { const s = typeof v === 'string' ? v.trim() : ''; if (s && !homes.includes(s)) homes.push(s) }
  const accounts = deps?.pool?.()?.getAccounts?.()
  if (Array.isArray(accounts)) for (const acc of accounts) add(acc.dir)
  const poolDir = defaultPoolDir()
  try { for (const e of readdirSync(poolDir, { withFileTypes: true })) { const fp = join(poolDir, e.name); if (e.isDirectory() || (e.isSymbolicLink() && statSafe(fp)?.isDirectory())) add(fp) } } catch {}
  add(homedir())
  return homes
}

function parseStepSummary(rawSteps: unknown): string {
  let parsed: unknown = rawSteps
  if (typeof rawSteps === 'string') { try { parsed = JSON.parse(unquoteSwarmArg(rawSteps)) } catch { return '' } }
  if (!Array.isArray(parsed) || !parsed.length) return ''
  const items = parsed as Array<{ status?: unknown; title?: unknown }>, cur = items.find((i) => i?.status === 'in_progress')
  const title = typeof cur?.title === 'string' && cur.title.trim() ? ` · ${cur.title.trim()}` : ''
  return `${items.filter((i) => i?.status === 'done').length}/${items.length} done${title}`
}

function parseWorkerTranscript(convId: string, logDir: string, lines: readonly string[], mtimeMs: number, coordId: string, compactL1: string): RawWorkerRecord {
  let lineOne = compactL1
  const fullL1 = readHeadBytes(join(logDir, 'transcript_full.jsonl'), 16_384)?.split('\n')[1]
  if (fullL1) try { const c = (JSON.parse(fullL1) as TranscriptEntry).content; if (typeof c === 'string') lineOne = c } catch {}
  const name = (/for @([a-zA-Z0-9_-]+)/.exec(lineOne) ?? /You are `([a-zA-Z0-9_-]+)`/.exec(lineOne))?.[1] ?? convId.slice(0, 8)
  let lastPost = '', lastAction = '', stepSummary = '', waiting = false
  const posts: SwarmBoardPost[] = []
  for (const line of lines) {
    let entry: TranscriptEntry
    try { entry = JSON.parse(line) as TranscriptEntry } catch { continue }
    if (entry.type === 'USER_INPUT') { if (typeof entry.content === 'string' && entry.content.includes('[swarm] new board message')) waiting = false; continue }
    if (entry.type !== 'PLANNER_RESPONSE') continue
    const text = typeof entry.content === 'string' ? entry.content.trim() : ''
    if (text) lastAction = text.replace(/\s+/g, ' ').slice(0, 120)
    const calls = Array.isArray(entry.tool_calls) ? (entry.tool_calls as ToolCallEntry[]) : []
    if (!calls.length) continue
    waiting = calls.some((tc) => tc?.name === 'swarm_wait')
    const at = typeof entry.created_at === 'string' ? entry.created_at : ''
    for (const tc of calls) {
      const tn = typeof tc?.name === 'string' ? tc.name : '', args = tc?.args && typeof tc.args === 'object' ? tc.args : {}
      if (tn === 'post_message' && args.text !== undefined) { const pt = unquoteSwarmArg(args.text).replace(/\s+/g, ' ').trim(); if (pt) { lastPost = pt; posts.push({ at, who: `@${name}`, text: pt }) } }
      else if (tn === 'update_steps' && args.steps !== undefined) { const s = parseStepSummary(args.steps); if (s) stepSummary = s }
      else if (tn === 'run_command' && args.toolSummary !== undefined) { const s = unquoteSwarmArg(args.toolSummary); if (s) lastAction = `Running: ${s}` }
      else if ((tn === 'edit_file' || tn === 'write_file') && args.Path !== undefined) { const fp = unquoteSwarmArg(args.Path); if (fp) lastAction = `${tn === 'edit_file' ? 'Editing' : 'Writing'} ${basename(fp)}` }
    }
  }
  return { id: convId.slice(0, 8), name, coordId, mtimeMs, steps: lines.length, waiting, lastAction, lastPost, stepSummary, posts }
}

function readCoordinatorMetadata(ref: CoordRef | undefined): CoordinatorMeta {
  const empty = (): CoordinatorMeta => ({ title: '', killed: new Set(), posts: [] })
  if (!ref) return empty()
  const { path: coordPath, st } = ref
  if (!st.isFile()) readFileSync(coordPath, 'utf8') // throws EISDIR for HTTP 500 contract
  const hit = coordCache.get(coordPath)
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.meta
  let title = ''
  const killed = new Set<string>(), posts: SwarmBoardPost[] = []
  for (const line of readFileSync(coordPath, 'utf8').split('\n')) {
    if (!line || (!line.includes('"swarm"') && !line.includes('"post_message"'))) continue
    let entry: TranscriptEntry
    try { entry = JSON.parse(line) as TranscriptEntry } catch { continue }
    const at = typeof entry.created_at === 'string' ? entry.created_at : ''
    for (const tc of (Array.isArray(entry.tool_calls) ? (entry.tool_calls as ToolCallEntry[]) : [])) {
      const args = tc?.args && typeof tc.args === 'object' ? tc.args : {}
      if (tc?.name === 'swarm') {
        const act = unquoteSwarmArg(args.action)
        if (act === 'title' && args.title !== undefined) title = unquoteSwarmArg(args.title)
        else if (act === 'kill' && args.name !== undefined) { const k = unquoteSwarmArg(args.name); if (k) killed.add(k) }
      } else if (tc?.name === 'post_message' && args.text !== undefined) {
        const pt = unquoteSwarmArg(args.text).replace(/\s+/g, ' ').trim()
        if (pt) posts.push({ at, who: 'coordinator', text: pt })
      }
    }
  }
  const meta: CoordinatorMeta = { title, killed, posts }
  setBounded(coordCache, coordPath, { mtimeMs: st.mtimeMs, size: st.size, meta })
  return meta
}

function scanActiveWorkers(homes: readonly string[], nowMs: number, windowMs: number): { workers: RawWorkerRecord[]; coordRefs: Map<string, CoordRef> } {
  const workers: RawWorkerRecord[] = [], coordRefs = new Map<string, CoordRef>(), seen = new Set<string>()
  const registerCoord = (brainDir: string, coordId: string): void => {
    if (!coordId || coordRefs.has(coordId)) return
    const p = join(brainDir, coordId, COMPACT_REL), st = statSafe(p)
    if (st) coordRefs.set(coordId, { path: p, st })
  }
  for (const home of homes) {
    const brainDir = join(home, '.gemini', 'antigravity-cli', 'brain'), dirSt = statSafe(brainDir)
    if (!dirSt || !dirSt.isDirectory()) { brainCache.delete(brainDir); continue }
    let bEntry = brainCache.get(brainDir)
    if (!bEntry || bEntry.mtimeMs !== dirSt.mtimeMs) {
      let convIds: string[]
      try { convIds = readdirSync(brainDir) } catch { continue }
      const prevNon = bEntry?.nonSwarm, prevActive = bEntry?.active, active = new Map<string, string>(), nonSwarm = new Set<string>()
      for (const id of convIds) { if (prevNon?.has(id)) nonSwarm.add(id); else active.set(id, prevActive?.get(id) ?? join(brainDir, id, COMPACT_REL)) }
      bEntry = { mtimeMs: dirSt.mtimeMs, active, nonSwarm }
      setBounded(brainCache, brainDir, bEntry)
    }
    for (const [convId, compactLog] of bEntry.active) {
      if (seen.has(convId)) continue
      const st = statSafe(compactLog)
      if (!st || !st.isFile() || nowMs - st.mtimeMs > windowMs) continue
      const cached = workerCache.get(compactLog)
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        seen.add(convId); registerCoord(brainDir, cached.worker.coordId); workers.push(cached.worker); continue
      }
      let head = readHeadBytes(compactLog, HEAD_PROBE)
      if (!head) continue
      let trimmed = head.trimStart(), nl = trimmed.indexOf('\n')
      if (nl < 0 && st.size > HEAD_PROBE) { head = readHeadBytes(compactLog, HEAD_FULL) ?? head; trimmed = head.trimStart(); nl = trimmed.indexOf('\n') }
      const firstLine = nl >= 0 ? trimmed.slice(0, nl) : trimmed
      if (!firstLine.includes('[swarm] new board message')) {
        if (nl >= 0) { bEntry.active.delete(convId); bEntry.nonSwarm.add(convId) }
        continue
      }
      let raw: string
      try { raw = st.size <= HEAD_PROBE ? head : readFileSync(compactLog, 'utf8') } catch { continue }
      const lines = raw.split('\n').filter(Boolean)
      if (lines.length < 2) continue
      let lineZero = '', lineOne = ''
      try { lineZero = String((JSON.parse(lines[0]!) as TranscriptEntry).content ?? '') } catch { continue }
      try { lineOne = String((JSON.parse(lines[1]!) as TranscriptEntry).content ?? '') } catch {}
      if (!lineZero.includes('[swarm] new board message')) { bEntry.active.delete(convId); bEntry.nonSwarm.add(convId); continue }
      seen.add(convId)
      const coordId = /sender=([0-9a-f-]{8,})/i.exec(lineOne)?.[1] ?? ''
      registerCoord(brainDir, coordId)
      const worker = parseWorkerTranscript(convId, join(brainDir, convId, LOG_SUFFIX), lines, st.mtimeMs, coordId, lineOne)
      setBounded(workerCache, compactLog, { mtimeMs: st.mtimeMs, size: st.size, worker })
      workers.push(worker)
    }
  }
  return { workers, coordRefs }
}

function buildSwarmSnapshot(coordId: string, rawWorkers: readonly RawWorkerRecord[], coordRef: CoordRef | undefined, nowMs: number): SwarmSnapshot {
  const coordMeta = readCoordinatorMetadata(coordRef), counts: SwarmStatusCounts = { total: rawWorkers.length, working: 0, waiting: 0, done: 0, idle: 0, finished: 0 }
  const workers: SwarmWorkerSnapshot[] = rawWorkers.map(({ posts: _p, ...rest }) => {
    const status: SwarmWorkerStatus = coordMeta.killed.has(rest.name) ? 'finished' : rest.waiting && /\[done\]/i.test(rest.lastPost) ? 'done' : rest.waiting ? 'waiting' : nowMs - rest.mtimeMs > IDLE_MS ? 'idle' : 'working'
    counts[status]++
    return { ...rest, status }
  })
  const posts: SwarmBoardPost[] = [...coordMeta.posts]
  for (const w of rawWorkers) posts.push(...w.posts)
  posts.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  const id = coordId || workers[0]!.id, latestActivityMs = workers[0]!.mtimeMs
  return { id, title: coordMeta.title || id.slice(0, 8), counts, workers, posts, latestActivityMs, latestActivityAt: new Date(latestActivityMs).toISOString() }
}

export function collectSwarmSnapshots(opts: SwarmCollectOptions = {}): SwarmSnapshot[] {
  const nowMs = opts.now ? opts.now() : Date.now()
  const { workers, coordRefs } = scanActiveWorkers(opts.homes ?? resolveSwarmHomes(), nowMs, clampWindow(opts.windowMinutes) * 60_000)
  if (!workers.length) return []
  workers.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const grouped = new Map<string, RawWorkerRecord[]>()
  for (const w of workers) { const g = grouped.get(w.coordId); if (g) g.push(w); else grouped.set(w.coordId, [w]) }
  const snapshots: SwarmSnapshot[] = []
  for (const [cid, gw] of grouped) snapshots.push(buildSwarmSnapshot(cid, gw, cid ? coordRefs.get(cid) : undefined, nowMs))
  snapshots.sort((a, b) => b.latestActivityMs - a.latestActivityMs)
  return opts.all === false ? snapshots.slice(0, 1) : snapshots
}

function formatPostTime(iso: string): string {
  if (!iso) return '--:--'
  const hit = postTimeCache.get(iso)
  if (hit !== undefined) return hit
  const dt = new Date(iso)
  const val = Number.isNaN(dt.getTime()) ? '--:--' : `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
  setBounded(postTimeCache, iso, val)
  return val
}

function formatSwarmText(swarm: SwarmSnapshot, mode: SwarmViewMode, nowMs: number): string {
  const out: string[] = [`Swarm: ${swarm.title}`, '']
  if (mode !== 'board') {
    const parts = STATUS_ORDER.filter((s) => swarm.counts[s] > 0).map((s) => `${swarm.counts[s]} ${s}`)
    out.push(`Workers (${parts.length ? `${swarm.counts.total}: ${parts.join(' · ')}` : swarm.counts.total}):`)
    for (const w of swarm.workers) {
      out.push(`• @${w.name} [${STATUS_BADGE[w.status]} · ${w.steps} steps · ${formatSwarmAge(nowMs - w.mtimeMs)}]`)
      if (w.stepSummary) out.push(`  Steps: ${w.stepSummary}`)
      if (w.status === 'working' && w.lastAction) out.push(`  Now: ${w.lastAction}`)
      else if (w.lastPost) out.push(`  Post: ${w.lastPost.slice(0, 140)}${w.lastPost.length > 140 ? '...' : ''}`)
      else if (w.lastAction) out.push(`  Last: ${w.lastAction}`)
    }
  }
  const limit = mode === 'board' ? 12 : 5
  if (swarm.posts.length) {
    if (mode !== 'board') out.push('')
    out.push(`Board (${swarm.posts.length} posts, latest ${Math.min(limit, swarm.posts.length)}):`)
    const maxLen = mode === 'board' ? 200 : 120
    for (const p of swarm.posts.slice(-limit)) out.push(`• [${formatPostTime(p.at)}] ${p.who}: ${p.text.slice(0, maxLen)}${p.text.length > maxLen ? '...' : ''}`)
  }
  return out.join('\n')
}

export function readSwarmStatus(opts: SwarmStatusOptions = {}): SwarmStatusResult {
  try {
    const windowMinutes = clampWindow(opts.windowMinutes), mode: SwarmViewMode = opts.mode ?? 'status', all = opts.all === true, nowMs = opts.now ? opts.now() : Date.now()
    const snapshots = collectSwarmSnapshots({ homes: opts.homes ?? resolveSwarmHomes(), windowMinutes, all, now: () => nowMs })
    if (opts.json) return { ok: true, text: JSON.stringify({ ok: true, mode, windowMinutes, all, generatedAt: new Date(nowMs).toISOString(), swarms: snapshots } satisfies SwarmJsonPayload, null, 2) }
    if (!snapshots.length) return { ok: true, text: `No active Antigravity swarm workers found in the last ${windowMinutes}m.` }
    const sections = snapshots.map((s) => formatSwarmText(s, mode, nowMs))
    return { ok: true, text: sections.length === 1 ? sections[0]! : `Active swarms (${sections.length}, last ${windowMinutes}m):\n\n${sections.join('\n\n---\n\n')}` }
  } catch (e) { return { ok: false, text: `swarm status failed: ${e instanceof Error ? e.message : String(e)}` } }
}

export function handleSwarmStatus(deps: CommandDeps, ctx: CommandContext): CommandResult {
  const args = ctx.parts.slice(1).map((p) => p.trim()).filter(Boolean), first = (args[0] ?? '').toLowerCase(), hasMode = first === 'status' || first === 'board'
  const parsed = parseSwarmFlags(hasMode ? args.slice(1) : args, hasMode ? first : 'status')
  if (!parsed) return err('Usage: /agy swarm [status|board] [--all] [--json] [minutes]')
  const res = readSwarmStatus({ homes: resolveSwarmHomes(deps), mode: parsed.mode, all: parsed.all, json: parsed.json, ...(parsed.windowMinutes !== undefined ? { windowMinutes: parsed.windowMinutes } : {}) })
  return res.ok ? ok(res.text) : err(res.text)
}
