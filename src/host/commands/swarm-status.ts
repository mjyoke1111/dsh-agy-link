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

export interface SwarmStatusOptions {
  homes?: readonly string[]
  windowMinutes?: number
  mode?: SwarmViewMode
  now?: () => number
}

export interface SwarmStatusResult {
  ok: boolean
  text: string
}

interface SwarmBoardPost {
  at: string
  who: string
  text: string
}

interface SwarmWorkerSnapshot {
  id: string
  name: string
  coordId: string
  mtimeMs: number
  steps: number
  waiting: boolean
  lastAction: string
  lastPost: string
  stepSummary: string
  posts: SwarmBoardPost[]
}

interface TranscriptEntry {
  type?: unknown
  content?: unknown
  created_at?: unknown
  tool_calls?: unknown
}

interface ToolCallEntry {
  name?: unknown
  args?: Record<string, unknown>
}

const DEFAULT_WINDOW_MINUTES = 90
const MIN_WINDOW_MINUTES = 1
const MAX_WINDOW_MINUTES = 7 * 24 * 60
const IDLE_THRESHOLD_MS = 180_000
const FULL_HEADER_READ_BYTES = 16_384

export function unquoteSwarmArg(value: unknown): string {
  if (typeof value !== 'string') return ''
  const s = value.trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    try {
      const parsed = JSON.parse(s)
      if (typeof parsed === 'string') return parsed
    } catch {
      // fall through to manual unwrapping
    }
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

export function parseSwarmSubcommand(raw: string): { mode: SwarmViewMode; windowMinutes?: number } | null {
  const m = /^(status|board)(?:\s+(\d+))?$/i.exec(raw.trim())
  if (!m) return null
  const mode = m[1]!.toLowerCase() as SwarmViewMode
  if (m[2] !== undefined) {
    const mins = Number.parseInt(m[2], 10)
    if (Number.isFinite(mins) && mins > 0) return { mode, windowMinutes: mins }
  }
  return { mode }
}

export function resolveSwarmHomes(deps?: Pick<CommandDeps, 'pool'>): string[] {
  const homes: string[] = []
  const addHome = (candidate: unknown): void => {
    if (typeof candidate !== 'string') return
    const trimmed = candidate.trim()
    if (trimmed !== '' && !homes.includes(trimmed)) homes.push(trimmed)
  }
  const accounts = deps?.pool?.()?.getAccounts?.()
  if (Array.isArray(accounts)) {
    for (const acc of accounts) {
      addHome(acc.dir)
    }
  }
  const poolDir = defaultPoolDir()
  if (existsSync(poolDir)) {
    try {
      for (const entry of readdirSync(poolDir)) {
        const fp = join(poolDir, entry)
        try {
          if (statSync(fp).isDirectory()) addHome(fp)
        } catch {
          // ignore unreadable pool entries
        }
      }
    } catch {
      // ignore unreadable pool dir
    }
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
    const bytesRead = readSync(fd, buf, 0, buf.length, 0)
    const lines = buf.toString('utf8', 0, bytesRead).split('\n')
    if (lines[1]) {
      const parsed = JSON.parse(lines[1]) as TranscriptEntry
      if (typeof parsed.content === 'string') return parsed.content
    }
  } catch {
    // ignore truncated or malformed full header
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch { /* ignore */ }
    }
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
    try {
      parsed = JSON.parse(unquoteSwarmArg(rawSteps))
    } catch {
      return ''
    }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return ''
  const items = parsed as Array<{ status?: unknown; title?: unknown }>
  const doneCount = items.filter((item) => item?.status === 'done').length
  const current = items.find((item) => item?.status === 'in_progress')
  const title = typeof current?.title === 'string' && current.title.trim() !== '' ? ` · ${current.title.trim()}` : ''
  return `${doneCount}/${items.length} done${title}`
}

function parseWorkerTranscript(
  convId: string,
  logDir: string,
  lines: readonly string[],
  mtimeMs: number,
  coordId: string,
  lineOne: string,
): SwarmWorkerSnapshot {
  const name = extractWorkerName(logDir, lineOne, convId)
  let lastPost = ''
  let lastAction = ''
  let stepSummary = ''
  let waiting = false
  const posts: SwarmBoardPost[] = []

  for (const line of lines) {
    let entry: TranscriptEntry
    try {
      entry = JSON.parse(line) as TranscriptEntry
    } catch {
      continue
    }
    if (entry.type === 'USER_INPUT') {
      const content = typeof entry.content === 'string' ? entry.content : ''
      if (content.includes('[swarm] new board message')) waiting = false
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
        if (postText !== '') {
          lastPost = postText
          posts.push({ at: createdAt, who: `@${name}`, text: postText })
        }
      } else if (toolName === 'update_steps' && args.steps !== undefined) {
        const summary = parseStepSummary(args.steps)
        if (summary !== '') stepSummary = summary
      } else if (toolName === 'run_command' && args.toolSummary !== undefined) {
        const summary = unquoteSwarmArg(args.toolSummary)
        if (summary !== '') lastAction = `Running: ${summary}`
      } else if (toolName === 'edit_file' && args.Path !== undefined) {
        const filePath = unquoteSwarmArg(args.Path)
        if (filePath !== '') lastAction = `Editing ${basename(filePath)}`
      } else if (toolName === 'write_file' && args.Path !== undefined) {
        const filePath = unquoteSwarmArg(args.Path)
        if (filePath !== '') lastAction = `Writing ${basename(filePath)}`
      }
    }
  }

  return { id: convId.slice(0, 8), name, coordId, mtimeMs, steps: lines.length, waiting, lastAction, lastPost, stepSummary, posts }
}

function readCoordinatorMetadata(coordTranscriptPath: string | undefined): {
  title: string
  killed: Set<string>
  posts: SwarmBoardPost[]
} {
  let title = ''
  const killed = new Set<string>()
  const posts: SwarmBoardPost[] = []
  if (!coordTranscriptPath || !existsSync(coordTranscriptPath)) return { title, killed, posts }

  const lines = readFileSync(coordTranscriptPath, 'utf8').split('\n')
  for (const line of lines) {
    if (!line || (!line.includes('"swarm"') && !line.includes('"post_message"'))) continue
    let entry: TranscriptEntry
    try {
      entry = JSON.parse(line) as TranscriptEntry
    } catch {
      continue
    }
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

function formatPostTime(iso: string): string {
  if (!iso) return '--:--'
  const dt = new Date(iso)
  return Number.isNaN(dt.getTime()) ? '--:--' : dt.toTimeString().slice(0, 5)
}

function workerBadge(w: SwarmWorkerSnapshot, killed: ReadonlySet<string>, nowMs: number): string {
  if (killed.has(w.name)) return 'FINISHED'
  if (w.waiting && /\[done\]/i.test(w.lastPost)) return 'DONE (waiting)'
  if (w.waiting) return 'WAITING'
  if (nowMs - w.mtimeMs > IDLE_THRESHOLD_MS) return 'IDLE'
  return 'WORKING'
}

export function readSwarmStatus(opts: SwarmStatusOptions = {}): SwarmStatusResult {
  try {
    const rawMinutes = opts.windowMinutes ?? DEFAULT_WINDOW_MINUTES
    const windowMinutes = Math.min(MAX_WINDOW_MINUTES, Math.max(MIN_WINDOW_MINUTES, Math.floor(rawMinutes)))
    const windowMs = windowMinutes * 60_000
    const mode: SwarmViewMode = opts.mode ?? 'status'
    const nowMs = opts.now ? opts.now() : Date.now()
    const homes = opts.homes ?? resolveSwarmHomes()

    const workers: SwarmWorkerSnapshot[] = []
    const coordPaths = new Map<string, string>()

    for (const home of homes) {
      const brainDir = join(home, '.gemini', 'antigravity-cli', 'brain')
      if (!existsSync(brainDir)) continue
      let convIds: string[]
      try {
        convIds = readdirSync(brainDir)
      } catch {
        continue
      }
      for (const convId of convIds) {
        const logDir = join(brainDir, convId, '.system_generated', 'logs')
        const compactLog = join(logDir, 'transcript.jsonl')
        if (!existsSync(compactLog)) continue
        let mtimeMs: number
        try {
          mtimeMs = statSync(compactLog).mtimeMs
        } catch {
          continue
        }
        if (nowMs - mtimeMs > windowMs) continue
        const lines = readFileSync(compactLog, 'utf8').split('\n').filter(Boolean)
        if (lines.length < 2) continue

        let lineZero = ''
        let lineOne = ''
        try { lineZero = String((JSON.parse(lines[0]!) as TranscriptEntry).content ?? '') } catch { continue }
        try { lineOne = String((JSON.parse(lines[1]!) as TranscriptEntry).content ?? '') } catch { /* fallback empty */ }
        if (!lineZero.includes('[swarm] new board message')) continue

        const senderMatch = /sender=([0-9a-f-]{8,})/i.exec(lineOne)
        const coordId = senderMatch?.[1] ?? ''
        if (coordId !== '' && !coordPaths.has(coordId)) {
          coordPaths.set(coordId, join(brainDir, coordId, '.system_generated', 'logs', 'transcript.jsonl'))
        }
        workers.push(parseWorkerTranscript(convId, logDir, lines, mtimeMs, coordId, lineOne))
      }
    }

    if (workers.length === 0) {
      return { ok: true, text: `No active Antigravity swarm workers found in the last ${windowMinutes}m.` }
    }

    workers.sort((a, b) => b.mtimeMs - a.mtimeMs)
    const activeCoord = workers[0]!.coordId
    const swarmWorkers = activeCoord !== '' ? workers.filter((w) => w.coordId === activeCoord) : workers
    const coordMeta = readCoordinatorMetadata(activeCoord !== '' ? coordPaths.get(activeCoord) : undefined)

    const out: string[] = [`Swarm: ${coordMeta.title || activeCoord.slice(0, 8) || swarmWorkers[0]!.id}`, '']

    if (mode !== 'board') {
      out.push(`Workers (${swarmWorkers.length}):`)
      for (const w of swarmWorkers) {
        const badge = workerBadge(w, coordMeta.killed, nowMs)
        out.push(`• @${w.name} [${badge} · ${w.steps} steps · ${formatSwarmAge(nowMs - w.mtimeMs)}]`)
        if (w.stepSummary !== '') out.push(`  Steps: ${w.stepSummary}`)
        if (badge === 'WORKING' && w.lastAction !== '') {
          out.push(`  Now: ${w.lastAction}`)
        } else if (w.lastPost !== '') {
          out.push(`  Post: ${w.lastPost.slice(0, 140)}${w.lastPost.length > 140 ? '...' : ''}`)
        } else if (w.lastAction !== '') {
          out.push(`  Last: ${w.lastAction}`)
        }
      }
    }

    const allPosts: SwarmBoardPost[] = [...coordMeta.posts]
    for (const w of swarmWorkers) allPosts.push(...w.posts)
    allPosts.sort((a, b) => a.at.localeCompare(b.at))

    const limit = mode === 'board' ? 12 : 5
    if (allPosts.length > 0) {
      if (mode !== 'board') out.push('')
      out.push(`Board (${allPosts.length} posts, latest ${Math.min(limit, allPosts.length)}):`)
      const maxLen = mode === 'board' ? 200 : 120
      for (const p of allPosts.slice(-limit)) {
        const snippet = `${p.text.slice(0, maxLen)}${p.text.length > maxLen ? '...' : ''}`
        out.push(`• [${formatPostTime(p.at)}] ${p.who}: ${snippet}`)
      }
    }

    return { ok: true, text: out.join('\n') }
  } catch (e) {
    return { ok: false, text: `swarm status failed: ${e instanceof Error ? e.message : String(e)}` }
  }
}

export function handleSwarmStatus(deps: CommandDeps, ctx: CommandContext): CommandResult {
  const first = (ctx.parts[1] ?? '').trim().toLowerCase()
  let mode: SwarmViewMode = 'status'
  let windowArg = ctx.parts[1]
  if (first === 'board' || first === 'status') {
    mode = first
    windowArg = ctx.parts[2]
  }
  const parsedMinutes = windowArg !== undefined ? Number.parseInt(windowArg, 10) : Number.NaN
  const res = readSwarmStatus({
    homes: resolveSwarmHomes(deps),
    mode,
    ...(Number.isFinite(parsedMinutes) && parsedMinutes > 0 ? { windowMinutes: parsedMinutes } : {}),
  })
  return res.ok ? ok(res.text) : err(res.text)
}
