// Non-interrupting, read-only Antigravity swarm dashboard (`/aswarm status`,
// `/aswarm board`, `/agy swarm`). Inspects Antigravity's on-disk brain
// transcript logs directly without sending a prompt or cancelling an active turn.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { defaultPoolDir } from '../../domain/accounts/paths.ts'
import { err, ok, type CommandContext, type CommandDeps } from './shared.ts'

export type SwarmViewMode = 'status' | 'board'
export type SwarmWorkerStatus = 'working' | 'waiting' | 'done' | 'idle' | 'finished'

export interface SwarmStatusCounts {
  total: number; working: number; waiting: number; done: number; idle: number; finished: number
}

export interface SwarmBoardPost { at: string; who: string; text: string }

export interface SwarmWorkerSnapshot {
  id: string; name: string; coordId: string; status: SwarmWorkerStatus
  mtimeMs: number; steps: number; waiting: boolean
  lastAction: string; lastPost: string; stepSummary: string
}

export interface SwarmSnapshot {
  id: string; title: string; counts: SwarmStatusCounts
  workers: SwarmWorkerSnapshot[]; posts: SwarmBoardPost[]
  latestActivityMs: number; latestActivityAt: string
}

export interface SwarmCollectOptions {
  homes?: readonly string[]; windowMinutes?: number; all?: boolean; now?: () => number
}

export interface SwarmStatusOptions extends SwarmCollectOptions {
  mode?: SwarmViewMode; json?: boolean
}

export interface SwarmStatusResult { ok: boolean; text: string }

export interface ParsedSwarmArgs {
  mode: SwarmViewMode; windowMinutes?: number; all: boolean; json: boolean
}

export interface SwarmJsonPayload {
  ok: true; mode: SwarmViewMode; windowMinutes: number; all: boolean
  generatedAt: string; swarms: SwarmSnapshot[]
}

interface RawWorkerRecord extends Omit<SwarmWorkerSnapshot, 'status'> { posts: SwarmBoardPost[] }
interface CoordinatorMeta { title: string; killed: Set<string>; posts: SwarmBoardPost[] }
interface TranscriptEntry { type?: unknown; content?: unknown; created_at?: unknown; tool_calls?: unknown }
interface ToolCallEntry { name?: unknown; args?: Record<string, unknown> }

const DEFAULT_WINDOW_MINUTES = 90
const MIN_WINDOW_MINUTES = 1
const MAX_WINDOW_MINUTES = 7 * 24 * 60
const IDLE_THRESHOLD_MS = 180_000
const FULL_HEADER_READ_BYTES = 16_384
const STATUS_ORDER: readonly SwarmWorkerStatus[] = ['working', 'waiting', 'done', 'idle', 'finished']
const STATUS_BADGE: Record<SwarmWorkerStatus, string> = {
  working: 'WORKING', waiting: 'WAITING', done: 'DONE (waiting)', idle: 'IDLE', finished: 'FINISHED',
}

export function unquoteSwarmArg(value: unknown): string {
  if (typeof value !== 'string') return ''
  const s = value.trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    try {
      const parsed = JSON.parse(s)
      if (typeof parsed === 'string') return parsed
    } catch { /* fall through to manual unwrapping */ }
    return s.slice(1, -1)
  }
  return s
}

export function formatSwarmAge(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000))
  if (sec < 60) return `${sec}s ago`
  const m = Math.floor(sec / 60)
  const s = sec % 60
  if (m < 60) return `${m}m${s > 0 ? `${s}s` : ''} ago`
  return `${Math.floor(m / 60)}h${m % 60}m ago`
}

function clampWindowMinutes(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_WINDOW_MINUTES
  return Math.min(MAX_WINDOW_MINUTES, Math.max(MIN_WINDOW_MINUTES, Math.floor(raw)))
}

function parseSwarmFlags(tokens: readonly string[], mode: SwarmViewMode): ParsedSwarmArgs | null {
  let windowMinutes: number | undefined
  let all = false
  let json = false
  for (const rawTok of tokens) {
    const tok = rawTok.trim().toLowerCase()
    if (tok === '') continue
    if (tok === '--all') all = true
    else if (tok === '--json') json = true
    else if (/^\d+$/.test(tok) && windowMinutes === undefined) {
      const mins = Number.parseInt(tok, 10)
      if (Number.isFinite(mins) && mins > 0) windowMinutes = mins
    } else return null
  }
  return { mode, all, json, ...(windowMinutes !== undefined ? { windowMinutes } : {}) }
}

export function parseSwarmSubcommand(raw: string): ParsedSwarmArgs | null {
  const tokens = raw.trim().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return null
  const first = tokens[0]!.toLowerCase()
  if (first !== 'status' && first !== 'board') return null
  return parseSwarmFlags(tokens.slice(1), first)
}

export function resolveSwarmHomes(deps?: Pick<CommandDeps, 'pool'>): string[] {
  const homes: string[] = []
  const addHome = (candidate: unknown): void => {
    if (typeof candidate !== 'string') return
    const trimmed = candidate.trim()
    if (trimmed !== '' && !homes.includes(trimmed)) homes.push(trimmed)
  }
  const accounts = deps?.pool?.()?.getAccounts?.()
  if (Array.isArray(accounts)) for (const acc of accounts) addHome(acc.dir)
  const poolDir = defaultPoolDir()
  if (existsSync(poolDir)) {
    try {
      for (const entry of readdirSync(poolDir)) {
        const fp = join(poolDir, entry)
        try { if (statSync(fp).isDirectory()) addHome(fp) } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }
  addHome(homedir())
  return homes
}

function readFullLineOne(logDir: string, fallback: string): string {
  const fullLog = join(logDir, 'transcript_full.jsonl')
  if (!existsSync(fullLog)) return fallback
  let fd: number | undefined
  try {
    fd = openSync(fullLog, 'r')
    const buf = Buffer.alloc(FULL_HEADER_READ_BYTES)
    const lines = buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, 0)).split('\n')
    if (lines[1]) {
      const parsed = JSON.parse(lines[1]) as TranscriptEntry
      if (typeof parsed.content === 'string') return parsed.content
    }
  } catch { /* ignore truncated or malformed full header */ } finally {
    if (fd !== undefined) try { closeSync(fd) } catch { /* ignore */ }
  }
  return fallback
}

function extractWorkerName(logDir: string, compactLineOne: string, convId: string): string {
  const fullLineOne = readFullLineOne(logDir, compactLineOne)
  const match = /for @([a-zA-Z0-9_-]+)/.exec(fullLineOne) ?? /You are `([a-zA-Z0-9_-]+)`/.exec(fullLineOne)
  return match?.[1] ?? convId.slice(0, 8)
}

function parseStepSummary(rawSteps: unknown): string {
  let parsed: unknown = rawSteps
  if (typeof rawSteps === 'string') {
    try { parsed = JSON.parse(unquoteSwarmArg(rawSteps)) } catch { return '' }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return ''
  const items = parsed as Array<{ status?: unknown; title?: unknown }>
  const doneCount = items.filter((item) => item?.status === 'done').length
  const current = items.find((item) => item?.status === 'in_progress')
  const title = typeof current?.title === 'string' && current.title.trim() !== '' ? ` · ${current.title.trim()}` : ''
  return `${doneCount}/${items.length} done${title}`
}

function parseWorkerTranscript(
  convId: string, logDir: string, lines: readonly string[], mtimeMs: number, coordId: string, lineOne: string,
): RawWorkerRecord {
  const name = extractWorkerName(logDir, lineOne, convId)
  let lastPost = ''
  let lastAction = ''
  let stepSummary = ''
  let waiting = false
  const posts: SwarmBoardPost[] = []

  for (const line of lines) {
    let entry: TranscriptEntry
    try { entry = JSON.parse(line) as TranscriptEntry } catch { continue }
    if (entry.type === 'USER_INPUT') {
      if (typeof entry.content === 'string' && entry.content.includes('[swarm] new board message')) waiting = false
      continue
    }
    if (entry.type !== 'PLANNER_RESPONSE') continue
    const text = typeof entry.content === 'string' ? entry.content.trim() : ''
    if (text !== '') lastAction = text.replace(/\s+/g, ' ').slice(0, 120)
    const toolCalls = Array.isArray(entry.tool_calls) ? (entry.tool_calls as ToolCallEntry[]) : []
    if (toolCalls.length === 0) continue
    waiting = toolCalls.some((tc) => tc?.name === 'swarm_wait')
    const createdAt = typeof entry.created_at === 'string' ? entry.created_at : ''
    for (const tc of toolCalls) {
      const toolName = typeof tc?.name === 'string' ? tc.name : ''
      const args = tc?.args && typeof tc.args === 'object' ? tc.args : {}
      if (toolName === 'post_message' && args.text !== undefined) {
        const postText = unquoteSwarmArg(args.text).replace(/\s+/g, ' ').trim()
        if (postText !== '') { lastPost = postText; posts.push({ at: createdAt, who: `@${name}`, text: postText }) }
      } else if (toolName === 'update_steps' && args.steps !== undefined) {
        const summary = parseStepSummary(args.steps)
        if (summary !== '') stepSummary = summary
      } else if (toolName === 'run_command' && args.toolSummary !== undefined) {
        const summary = unquoteSwarmArg(args.toolSummary)
        if (summary !== '') lastAction = `Running: ${summary}`
      } else if ((toolName === 'edit_file' || toolName === 'write_file') && args.Path !== undefined) {
        const filePath = unquoteSwarmArg(args.Path)
        if (filePath !== '') lastAction = `${toolName === 'edit_file' ? 'Editing' : 'Writing'} ${basename(filePath)}`
      }
    }
  }
  return { id: convId.slice(0, 8), name, coordId, mtimeMs, steps: lines.length, waiting, lastAction, lastPost, stepSummary, posts }
}

function readCoordinatorMetadata(coordTranscriptPath: string | undefined): CoordinatorMeta {
  let title = ''
  const killed = new Set<string>()
  const posts: SwarmBoardPost[] = []
  if (!coordTranscriptPath || !existsSync(coordTranscriptPath)) return { title, killed, posts }

  for (const line of readFileSync(coordTranscriptPath, 'utf8').split('\n')) {
    if (!line || (!line.includes('"swarm"') && !line.includes('"post_message"'))) continue
    let entry: TranscriptEntry
    try { entry = JSON.parse(line) as TranscriptEntry } catch { continue }
    const createdAt = typeof entry.created_at === 'string' ? entry.created_at : ''
    const toolCalls = Array.isArray(entry.tool_calls) ? (entry.tool_calls as ToolCallEntry[]) : []
    for (const tc of toolCalls) {
      const args = tc?.args && typeof tc.args === 'object' ? tc.args : {}
      if (tc?.name === 'swarm') {
        const action = unquoteSwarmArg(args.action)
        if (action === 'title' && args.title !== undefined) title = unquoteSwarmArg(args.title)
        if (action === 'kill' && args.name !== undefined) {
          const killedName = unquoteSwarmArg(args.name)
          if (killedName !== '') killed.add(killedName)
        }
      } else if (tc?.name === 'post_message' && args.text !== undefined) {
        const postText = unquoteSwarmArg(args.text).replace(/\s+/g, ' ').trim()
        if (postText !== '') posts.push({ at: createdAt, who: 'coordinator', text: postText })
      }
    }
  }
  return { title, killed, posts }
}

function classifyWorkerStatus(w: Pick<RawWorkerRecord, 'name' | 'waiting' | 'lastPost' | 'mtimeMs'>, killed: ReadonlySet<string>, nowMs: number): SwarmWorkerStatus {
  if (killed.has(w.name)) return 'finished'
  if (w.waiting && /\[done\]/i.test(w.lastPost)) return 'done'
  if (w.waiting) return 'waiting'
  if (nowMs - w.mtimeMs > IDLE_THRESHOLD_MS) return 'idle'
  return 'working'
}

function countWorkerStatuses(workers: readonly SwarmWorkerSnapshot[]): SwarmStatusCounts {
  const counts: SwarmStatusCounts = { total: workers.length, working: 0, waiting: 0, done: 0, idle: 0, finished: 0 }
  for (const w of workers) counts[w.status]++
  return counts
}

function scanActiveWorkers(homes: readonly string[], nowMs: number, windowMs: number): {
  workers: RawWorkerRecord[]
  coordPaths: Map<string, string>
} {
  const workers: RawWorkerRecord[] = []
  const coordPaths = new Map<string, string>()
  const seenConvIds = new Set<string>()

  for (const home of homes) {
    const brainDir = join(home, '.gemini', 'antigravity-cli', 'brain')
    if (!existsSync(brainDir)) continue
    let convIds: string[]
    try { convIds = readdirSync(brainDir) } catch { continue }
    for (const convId of convIds) {
      if (seenConvIds.has(convId)) continue
      const logDir = join(brainDir, convId, '.system_generated', 'logs')
      const compactLog = join(logDir, 'transcript.jsonl')
      if (!existsSync(compactLog)) continue
      let mtimeMs: number
      try { mtimeMs = statSync(compactLog).mtimeMs } catch { continue }
      if (nowMs - mtimeMs > windowMs) continue
      let lines: string[]
      try { lines = readFileSync(compactLog, 'utf8').split('\n').filter(Boolean) } catch { continue }
      if (lines.length < 2) continue

      let lineZero = ''
      let lineOne = ''
      try { lineZero = String((JSON.parse(lines[0]!) as TranscriptEntry).content ?? '') } catch { continue }
      try { lineOne = String((JSON.parse(lines[1]!) as TranscriptEntry).content ?? '') } catch { /* fallback */ }
      if (!lineZero.includes('[swarm] new board message')) continue

      seenConvIds.add(convId)
      const coordId = /sender=([0-9a-f-]{8,})/i.exec(lineOne)?.[1] ?? ''
      if (coordId !== '' && !coordPaths.has(coordId)) {
        const coordLog = join(brainDir, coordId, '.system_generated', 'logs', 'transcript.jsonl')
        if (existsSync(coordLog)) coordPaths.set(coordId, coordLog)
      }
      workers.push(parseWorkerTranscript(convId, logDir, lines, mtimeMs, coordId, lineOne))
    }
  }
  return { workers, coordPaths }
}

function buildSwarmSnapshot(coordId: string, rawWorkers: readonly RawWorkerRecord[], coordPath: string | undefined, nowMs: number): SwarmSnapshot {
  const coordMeta = readCoordinatorMetadata(coordPath)
  const workers: SwarmWorkerSnapshot[] = rawWorkers.map(({ posts: _posts, ...rest }) => ({
    ...rest,
    status: classifyWorkerStatus(rest, coordMeta.killed, nowMs),
  }))
  const posts: SwarmBoardPost[] = [...coordMeta.posts]
  for (const w of rawWorkers) posts.push(...w.posts)
  posts.sort((a, b) => a.at.localeCompare(b.at))

  const id = coordId !== '' ? coordId : workers[0]!.id
  const latestActivityMs = workers[0]!.mtimeMs
  return {
    id,
    title: coordMeta.title || id.slice(0, 8),
    counts: countWorkerStatuses(workers),
    workers,
    posts,
    latestActivityMs,
    latestActivityAt: new Date(latestActivityMs).toISOString(),
  }
}

export function collectSwarmSnapshots(opts: SwarmCollectOptions = {}): SwarmSnapshot[] {
  const windowMinutes = clampWindowMinutes(opts.windowMinutes)
  const nowMs = opts.now ? opts.now() : Date.now()
  const { workers, coordPaths } = scanActiveWorkers(opts.homes ?? resolveSwarmHomes(), nowMs, windowMinutes * 60_000)
  if (workers.length === 0) return []

  workers.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const grouped = new Map<string, RawWorkerRecord[]>()
  for (const w of workers) {
    const list = grouped.get(w.coordId)
    if (list) list.push(w)
    else grouped.set(w.coordId, [w])
  }

  const snapshots: SwarmSnapshot[] = []
  for (const [coordId, groupWorkers] of grouped) {
    snapshots.push(buildSwarmSnapshot(coordId, groupWorkers, coordId !== '' ? coordPaths.get(coordId) : undefined, nowMs))
  }
  snapshots.sort((a, b) => b.latestActivityMs - a.latestActivityMs)
  return opts.all === false ? snapshots.slice(0, 1) : snapshots
}

function formatPostTime(iso: string): string {
  if (!iso) return '--:--'
  const dt = new Date(iso)
  return Number.isNaN(dt.getTime()) ? '--:--' : dt.toTimeString().slice(0, 5)
}

function formatStatusCounts(counts: SwarmStatusCounts): string {
  const parts = STATUS_ORDER.filter((s) => counts[s] > 0).map((s) => `${counts[s]} ${s}`)
  return parts.length > 0 ? `${counts.total}: ${parts.join(' · ')}` : `${counts.total}`
}

function formatSwarmText(swarm: SwarmSnapshot, mode: SwarmViewMode, nowMs: number): string {
  const out: string[] = [`Swarm: ${swarm.title}`, '']
  if (mode !== 'board') {
    out.push(`Workers (${formatStatusCounts(swarm.counts)}):`)
    for (const w of swarm.workers) {
      out.push(`• @${w.name} [${STATUS_BADGE[w.status]} · ${w.steps} steps · ${formatSwarmAge(nowMs - w.mtimeMs)}]`)
      if (w.stepSummary !== '') out.push(`  Steps: ${w.stepSummary}`)
      if (w.status === 'working' && w.lastAction !== '') out.push(`  Now: ${w.lastAction}`)
      else if (w.lastPost !== '') out.push(`  Post: ${w.lastPost.slice(0, 140)}${w.lastPost.length > 140 ? '...' : ''}`)
      else if (w.lastAction !== '') out.push(`  Last: ${w.lastAction}`)
    }
  }
  const limit = mode === 'board' ? 12 : 5
  if (swarm.posts.length > 0) {
    if (mode !== 'board') out.push('')
    out.push(`Board (${swarm.posts.length} posts, latest ${Math.min(limit, swarm.posts.length)}):`)
    const maxLen = mode === 'board' ? 200 : 120
    for (const p of swarm.posts.slice(-limit)) {
      out.push(`• [${formatPostTime(p.at)}] ${p.who}: ${p.text.slice(0, maxLen)}${p.text.length > maxLen ? '...' : ''}`)
    }
  }
  return out.join('\n')
}

export function readSwarmStatus(opts: SwarmStatusOptions = {}): SwarmStatusResult {
  try {
    const windowMinutes = clampWindowMinutes(opts.windowMinutes)
    const mode: SwarmViewMode = opts.mode ?? 'status'
    const all = opts.all === true
    const nowMs = opts.now ? opts.now() : Date.now()
    const snapshots = collectSwarmSnapshots({ homes: opts.homes ?? resolveSwarmHomes(), windowMinutes, all, now: () => nowMs })

    if (opts.json) {
      const payload: SwarmJsonPayload = { ok: true, mode, windowMinutes, all, generatedAt: new Date(nowMs).toISOString(), swarms: snapshots }
      return { ok: true, text: JSON.stringify(payload, null, 2) }
    }
    if (snapshots.length === 0) {
      return { ok: true, text: `No active Antigravity swarm workers found in the last ${windowMinutes}m.` }
    }
    const sections = snapshots.map((s) => formatSwarmText(s, mode, nowMs))
    if (sections.length === 1) return { ok: true, text: sections[0]! }
    return { ok: true, text: `Active swarms (${sections.length}, last ${windowMinutes}m):\n\n${sections.join('\n\n---\n\n')}` }
  } catch (e) {
    return { ok: false, text: `swarm status failed: ${e instanceof Error ? e.message : String(e)}` }
  }
}

export function handleSwarmStatus(deps: CommandDeps, ctx: CommandContext): CommandResult {
  const args = ctx.parts.slice(1).map((p) => p.trim()).filter(Boolean)
  const first = (args[0] ?? '').toLowerCase()
  const hasMode = first === 'status' || first === 'board'
  const parsed = parseSwarmFlags(hasMode ? args.slice(1) : args, hasMode ? first : 'status')
  if (!parsed) return err('Usage: /agy swarm [status|board] [--all] [--json] [minutes]')

  const res = readSwarmStatus({
    homes: resolveSwarmHomes(deps),
    mode: parsed.mode,
    all: parsed.all,
    json: parsed.json,
    ...(parsed.windowMinutes !== undefined ? { windowMinutes: parsed.windowMinutes } : {}),
  })
  return res.ok ? ok(res.text) : err(res.text)
}
