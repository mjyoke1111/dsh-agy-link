import { readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { readJsonCached, statSafe } from '../../common/fast-io.ts'
import { extractQuotaErrorModel, isTransientBurstRateLimit, looksLikeHardRateLimit, looksLikeTosViolation, parseResetDurationMs, type AgyEvent } from '../../common/types.ts'
import type { InterruptedSubagentRecord } from '../../host/sessions.ts'
import { findBrainDir } from '../../runtime/agy/db/paths.ts'
import { attachSubagentTracker, detachSubagentTracker, SUBAGENT_LIVE_WINDOW_MS, type SubagentSnapshot, type SubagentSnapshotItem } from './live.ts'
import { ParentQuotaMonitor, type SubagentQuotaExhaustedInfo } from './parent-quota.ts'
import { TaskActivityTracker } from './task-activity.ts'
import { createTranscriptCursor, fileSizeOrZero, readTranscriptDelta, type TranscriptCursor } from './transcript-cursor.ts'

export type { SubagentQuotaExhaustedInfo }
export interface SubagentTrackerOptions {
  conversationId?: string; sessionKey?: string; accountHome?: string; resumed?: boolean
  onEvent: (event: AgyEvent) => void; onQuotaExhausted?: (info: SubagentQuotaExhaustedInfo) => void
  noteActivity?: () => void; pollIntervalMs?: number; log?: (message: string) => void
}
interface TrackedSubagent {
  conversationId: string; role: string; typeName: string; brainDir: string; state?: string
  terminal: boolean; cursor: TranscriptCursor; lines: number; startedAt: number; lastAt: number; lastAction: string
}

const PARENT_SUB_ERR_RE = /The subagent\b[\s\S]*?\bencountered an error/i
const CMD_EXIT_RE = /Command exited with code\b/i
const SUB_QUOTA_RE = /image failed to generate|failed to generate content|cloudcode-pa\.googleapis\.com|RESOURCE_EXHAUSTED|QUOTA_EXHAUSTED|Individual quota reached|agent executor error/i
const TERMINAL_STATUS_RE = /^(ERROR|FAILED|CANCELED|CANCELLED)$/i
const ERR_FAILED_RE = /^(ERROR|FAILED)$/i
const ROLE_RE = /The subagent\s+(.+?)\s+(?:\([^)]+\)\s+)?(?:with id|encountered an error)/i
const HEADING_RE = /^#+\s*/
const IGNORED_ERR_CODES = new Set(['ENOENT', 'EACCES', 'EPERM', 'EBUSY'])
const isActiveState = (s: string | undefined) => !s || s === 'SUBAGENT_STATE_ALIVE'

function noteFailure(log: ((m: string) => void) | undefined, what: string, err: unknown): void {
  if (err instanceof SyntaxError || IGNORED_ERR_CODES.has(String((err as { code?: unknown } | null)?.code))) return
  log?.(`subagent tracker: ${what} — ${String(err)}`)
}

export function extractAuthoritativeSubagentQuotaError(text: string, fromParentSystemMessage: boolean): boolean {
  if (!text || !looksLikeHardRateLimit(text) || isTransientBurstRateLimit(text) || looksLikeTosViolation(text)) return false
  return fromParentSystemMessage ? PARENT_SUB_ERR_RE.test(text) : (!CMD_EXIT_RE.test(text) && SUB_QUOTA_RE.test(text))
}

function parseJsonObj(v: unknown): Record<string, unknown> {
  if (!v) return {}
  if (typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
  if (typeof v === 'string') { try { const p = JSON.parse(v); if (p && typeof p === 'object' && !Array.isArray(p)) return p as Record<string, unknown> } catch { /* ignore */ } }
  return {}
}

function stringArg(obj: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === 'string' && v !== '') return (v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")) ? v.slice(1, -1) : v
  }
  return ''
}

const fileLabel = (p: string) => (p ? basename(p.replace(/\\/g, '/')) : '') || p || 'file'
const TOOL_FORMATTERS: Record<string, (a: Record<string, unknown>) => string> = {
  view_file: (a) => `Reading file: ${fileLabel(stringArg(a, 'Path', 'path', 'TargetFile', 'target_file', 'AbsolutePath', 'targetFile'))}`,
  read_file: (a) => `Reading file: ${fileLabel(stringArg(a, 'Path', 'path', 'TargetFile', 'target_file', 'AbsolutePath', 'targetFile'))}`,
  edit_file: (a) => `Editing/creating file: ${fileLabel(stringArg(a, 'Path', 'path', 'TargetFile', 'target_file', 'AbsolutePath'))}`,
  replace_file_content: (a) => `Editing/creating file: ${fileLabel(stringArg(a, 'Path', 'path', 'TargetFile', 'target_file', 'AbsolutePath'))}`,
  write_file: (a) => `Editing/creating file: ${fileLabel(stringArg(a, 'Path', 'path', 'TargetFile', 'target_file', 'AbsolutePath'))}`,
  create_file: (a) => `Editing/creating file: ${fileLabel(stringArg(a, 'Path', 'path', 'TargetFile', 'target_file', 'AbsolutePath'))}`,
  search_web: (a) => `Searching web: "${stringArg(a, 'query', 'Query', 'q').slice(0, 80)}"`,
  web_search: (a) => `Searching web: "${stringArg(a, 'query', 'Query', 'q').slice(0, 80)}"`,
  grep_search: (a) => `Searching code: "${stringArg(a, 'pattern', 'Pattern', 'query', 'Query', 'filename', 'Target').slice(0, 60)}"`,
  find_by_name: (a) => `Searching code: "${stringArg(a, 'pattern', 'Pattern', 'query', 'Query', 'filename', 'Target').slice(0, 60)}"`,
  list_dir: (a) => `Listing directory: ${stringArg(a, 'Path', 'path', 'Directory', 'dir') || '.'}`,
  ls: (a) => `Listing directory: ${stringArg(a, 'Path', 'path', 'Directory', 'dir') || '.'}`,
  run_command: (a) => `Running command: ${stringArg(a, 'toolSummary', 'description', 'Description') || stringArg(a, 'CommandLine', 'command_line', 'command', 'cmd').slice(0, 70)}`,
  bash: (a) => `Running command: ${stringArg(a, 'toolSummary', 'description', 'Description') || stringArg(a, 'CommandLine', 'command_line', 'command', 'cmd').slice(0, 70)}`,
  execute_command: (a) => `Running command: ${stringArg(a, 'toolSummary', 'description', 'Description') || stringArg(a, 'CommandLine', 'command_line', 'command', 'cmd').slice(0, 70)}`,
  generate_image: (a) => `Generating reference image: ${stringArg(a, 'prompt', 'Prompt', 'image_name').slice(0, 60)}`,
  send_message: () => 'Phase complete, reporting back to main agent',
  invoke_subagent: (a) => `Spawning subagent: ${stringArg(a, 'Role', 'role', 'TypeName', 'typeName') || 'subagent'}`,
  manage_subagents: (a) => `Managing subagent state (${stringArg(a, 'Action', 'action') || 'status'})`,
  schedule: () => 'Scheduling background task',
}

export function formatSubagentAction(role: string, tool: string, rawArgs: unknown): string {
  const fn = TOOL_FORMATTERS[tool]
  return `[Subagent · ${role}] ${fn ? fn(parseJsonObj(rawArgs)) : `Running tool: ${tool}`}`
}

export class SubagentTracker {
  private conversationId: string; private readonly accountHome: string | undefined; private brainDir: string | null = null
  private readonly trackedSubagents = new Map<string, TrackedSubagent>(); private readonly seenStepKeys = new Set<string>()
  private readonly descStats = new Map<string, string>(); private readonly taskActivity: TaskActivityTracker
  private readonly parentQuota = new ParentQuotaMonitor(); private timer: NodeJS.Timeout | null = null
  private active = false; private polling = false; private baselined = false
  private readonly pollIntervalMs: number; private parentCursor: TranscriptCursor = createTranscriptCursor()
  private sessionKey: string; private parentLines = 0; private lastActiveBeforeStop: InterruptedSubagentRecord[] = []

  constructor(private readonly opts: SubagentTrackerOptions) {
    this.conversationId = opts.conversationId ?? ''; this.accountHome = opts.accountHome
    this.sessionKey = opts.sessionKey ?? ''; this.pollIntervalMs = opts.pollIntervalMs ?? 500
    this.taskActivity = new TaskActivityTracker(opts.log)
  }

  setSessionKey(key: string): void { this.sessionKey = key }
  flush(): void { this.poll(true) }
  activeBackgroundTasks(now = Date.now()) { return this.taskActivity.activeTasks(now, SUBAGENT_LIVE_WINDOW_MS) }

  activeSubagents(): InterruptedSubagentRecord[] {
    const live = [...this.trackedSubagents.values()]
      .filter((s) => !s.terminal)
      .slice(0, 12)
      .map((s) => ({ conversationId: s.conversationId, role: s.role, typeName: s.typeName, ...(s.lastAction ? { lastAction: s.lastAction } : {}) }))
    return live.length > 0 ? live : this.lastActiveBeforeStop
  }

  setConversationId(cid: string): void {
    if (!cid || cid === this.conversationId) return
    this.conversationId = cid; this.brainDir = null; this.baselined = false; this.parentCursor = createTranscriptCursor()
    this.parentLines = 0; this.descStats.clear(); this.taskActivity.reset(); this.parentQuota.reset()
    if (this.active) { if (this.opts.resumed === true) { this.baselined = true; this.baselineExisting() } this.poll() }
  }

  start(): void {
    if (this.active) return
    this.active = true; attachSubagentTracker(this.sessionKey, this)
    if (this.opts.resumed === true && !this.baselined && this.conversationId) { this.baselined = true; this.baselineExisting() }
    this.poll()
    this.timer = setInterval(() => this.poll(), this.pollIntervalMs); this.timer.unref?.()
  }

  private baselineExisting(): void {
    try {
      this.brainDir ??= findBrainDir(this.conversationId, this.accountHome)
      if (!this.brainDir) return
      this.parentCursor = createTranscriptCursor(fileSizeOrZero(join(this.brainDir, '.system_generated', 'logs', 'transcript.jsonl')))
      this.taskActivity.baseline(this.brainDir); this.parentQuota.baseline(this.brainDir)
      this.scanSubagentsForConv(this.conversationId, true)
      for (const cid of Array.from(this.trackedSubagents.keys())) this.scanSubagentsForConv(cid, true)
    } catch (err) { noteFailure(this.opts.log, 'baseline', err) }
  }

  stop(): void {
    try { if (this.active && !this.polling && this.conversationId) this.poll() }
    finally {
      this.active = false; const stoppedAt = Date.now()
      this.lastActiveBeforeStop = [...this.trackedSubagents.values()]
        .filter((s) => !s.terminal)
        .slice(0, 12)
        .map((s) => ({ conversationId: s.conversationId, role: s.role, typeName: s.typeName, ...(s.lastAction ? { lastAction: s.lastAction } : {}) }))
      for (const s of this.trackedSubagents.values()) if (!s.terminal) { s.terminal = true; s.lastAt = stoppedAt; s.lastAction = 'Finished (turn ended)' }
      this.taskActivity.markAllStopped(stoppedAt); detachSubagentTracker(this.sessionKey, this)
      if (this.timer) { clearInterval(this.timer); this.timer = null }
    }
  }

  poll(force = false): void {
    if (this.polling || (!this.active && !force) || !this.conversationId) return
    this.polling = true
    try {
      this.brainDir ??= findBrainDir(this.conversationId, this.accountHome)
      if (!this.brainDir) return
      this.pollParentTranscript()
      this.parentQuota.poll(this.brainDir, (hit) => {
        this.emitSubagentEvent(`parent-retry-loop-${this.conversationId}`, '[Main turn] Repeated quota rate limits detected, aborting retries...\n', hit)
        this.opts.onQuotaExhausted?.(hit)
      })
      this.taskActivity.poll(this.brainDir, (ev) => this.emitSubagentEvent(ev.stepKey, ev.text, ev.raw))
      for (const cid of [this.conversationId, ...this.trackedSubagents.keys()]) this.scanSubagentsForConv(cid)
      for (const sub of this.trackedSubagents.values()) if (!sub.terminal) this.pollSubagentTranscript(sub)
    } catch (err) { noteFailure(this.opts.log, 'poll', err) }
    finally { this.polling = false }
  }

  private pollParentTranscript(): void {
    if (!this.brainDir) return
    for (const line of readTranscriptDelta(join(this.brainDir, '.system_generated', 'logs', 'transcript.jsonl'), this.parentCursor)) {
      let o: { step_index?: unknown; source?: unknown; type?: unknown; content?: unknown }
      try { o = JSON.parse(line) as typeof o } catch { continue }
      this.parentLines += 1
      if (o.source !== 'SYSTEM' || o.type !== 'SYSTEM_MESSAGE' || typeof o.content !== 'string' || !extractAuthoritativeSubagentQuotaError(o.content, true)) continue
      const qKey = `parent-quota-${typeof o.step_index === 'number' ? o.step_index : this.parentLines}`
      if (this.seenStepKeys.has(qKey)) continue
      const role = ROLE_RE.exec(o.content)?.[1]?.trim(), model = extractQuotaErrorModel(o.content), resetMs = parseResetDurationMs(o.content)
      this.emitSubagentEvent(qKey, `${role ? `[Subagent · ${role}]` : '[Subagent]'} Quota exhausted, preparing to switch accounts...\n`, o)
      this.opts.onQuotaExhausted?.({ source: 'parent-system-message', errorText: o.content, ...(role ? { role } : {}), ...(model ? { model } : {}), ...(resetMs !== undefined ? { resetMs } : {}) })
    }
  }

  private emitSubagentEvent(stepKey: string, text: string, raw: unknown): void {
    if (this.seenStepKeys.has(stepKey)) return
    this.seenStepKeys.add(stepKey)
    this.opts.onEvent({ kind: 'step', stepKey, stepKind: 'subagent', text, raw })
    this.opts.noteActivity?.()
  }

  private scanSubagentsForConv(cid: string, baselineOnly = false): void {
    const bDir = cid === this.conversationId ? this.brainDir : findBrainDir(cid, this.accountHome)
    if (!bDir) return
    const subagentsDir = join(bDir, '.system_generated', 'subagents')
    let files: string[]
    try { files = readdirSync(subagentsDir) } catch { return }
    for (const f of files) {
      if (!f.endsWith('.json')) continue
      const fullPath = join(subagentsDir, f), st = statSafe(fullPath)
      if (!st?.isFile()) continue
      const sig = `${st.mtimeMs}:${st.size}`
      if (!baselineOnly && this.descStats.get(fullPath) === sig) continue
      const obj = readJsonCached<{ conversationId?: unknown; subagentDescriptor?: { typeName?: unknown; role?: unknown }; state?: unknown } | null>(fullPath, null)
      if (!obj || typeof obj !== 'object') continue
      this.descStats.set(fullPath, sig)
      const subId = typeof obj.conversationId === 'string' ? obj.conversationId : f.slice(0, -5)
      if (!subId) continue
      const rawState = typeof obj.state === 'string' && obj.state.trim() !== '' ? obj.state.trim() : undefined
      const existing = this.trackedSubagents.get(subId)
      if (existing) {
        if (!existing.terminal && rawState !== undefined && rawState !== existing.state && !isActiveState(rawState)) {
          this.pollSubagentTranscript(existing)
          existing.state = rawState; existing.terminal = true; existing.lastAt = Date.now(); existing.lastAction = `Stopped (${rawState})`
          const stateKey = `subagent-state-${subId}-${rawState}`
          if (baselineOnly) this.seenStepKeys.add(stateKey)
          else this.emitSubagentEvent(stateKey, `[Subagent · ${existing.role}] Subagent stopped (${rawState})\n`, obj)
        }
        continue
      }
      const desc = obj.subagentDescriptor
      const role = typeof desc?.role === 'string' && desc.role ? desc.role : 'Worker'
      const typeName = typeof desc?.typeName === 'string' && desc.typeName ? desc.typeName : 'Subagent'
      const subBrainDir = findBrainDir(subId, this.accountHome) ?? join(bDir!, '..', subId)
      const active = isActiveState(rawState), descMtime = baselineOnly ? st.mtimeMs : Date.now()
      const tracked: TrackedSubagent = {
        conversationId: subId, role, typeName, brainDir: subBrainDir, ...(rawState !== undefined ? { state: rawState } : {}),
        terminal: !active, cursor: createTranscriptCursor(baselineOnly ? fileSizeOrZero(join(subBrainDir, '.system_generated', 'logs', 'transcript.jsonl')) : 0),
        lines: 0, startedAt: descMtime, lastAt: descMtime, lastAction: active ? `Started subagent (${typeName})` : `Not running (${rawState ?? 'unknown'})`,
      }
      this.trackedSubagents.set(subId, tracked)
      const spawnKey = `subagent-spawn-${subId}`
      if (baselineOnly) this.seenStepKeys.add(spawnKey)
      else if (active) this.emitSubagentEvent(spawnKey, `[Subagent · ${role}] Started subagent (${typeName})\n`, obj)
      else {
        this.seenStepKeys.add(spawnKey); this.pollSubagentTranscript(tracked, true)
        if (rawState !== undefined) this.emitSubagentEvent(`subagent-state-${subId}-${rawState}`, `[Subagent · ${role}] Subagent not running (${rawState})\n`, obj)
      }
    }
  }

  private pollSubagentTranscript(sub: TrackedSubagent, quotaOnly = false): void {
    for (const line of readTranscriptDelta(join(sub.brainDir, '.system_generated', 'logs', 'transcript.jsonl'), sub.cursor)) {
      let o: { step_index?: unknown; type?: unknown; status?: unknown; content?: unknown; tool_calls?: Array<{ name?: unknown; args?: unknown }> }
      try { o = JSON.parse(line) as typeof o } catch { continue }
      const stepIdx = typeof o.step_index === 'number' ? o.step_index : ++sub.lines
      if (typeof o.step_index === 'number') sub.lines += 1
      const baseKey = `subagent-${sub.conversationId}-${stepIdx}`
      if (!quotaOnly) {
        if (Array.isArray(o.tool_calls) && o.tool_calls.length > 0) {
          o.tool_calls.forEach((tc, i) => {
            const toolName = typeof tc?.name === 'string' ? tc.name : ''
            if (!toolName) return
            const msg = formatSubagentAction(sub.role, toolName, tc.args)
            sub.lastAction = msg; sub.lastAt = Date.now()
            this.emitSubagentEvent(`${baseKey}-tc-${i}`, `${msg}\n`, o)
          })
        } else if (o.type === 'PLANNER_RESPONSE' && typeof o.content === 'string' && o.content.trim()) {
          const firstLine = o.content.trim().split('\n')[0]!.replace(HEADING_RE, '').slice(0, 100)
          if (firstLine) this.emitSubagentEvent(`${baseKey}-content`, `[Subagent · ${sub.role}] Progress: ${firstLine}\n`, o)
        }
      }
      if (typeof o.status === 'string' && TERMINAL_STATUS_RE.test(o.status.trim())) {
        if (!quotaOnly) this.emitSubagentEvent(`${baseKey}-status`, `[Subagent · ${sub.role}] Execution failed/aborted (${o.status})\n`, o)
        if (ERR_FAILED_RE.test(o.status.trim()) && typeof o.content === 'string' && extractAuthoritativeSubagentQuotaError(o.content, false)) {
          const qKey = `subagent-quota-${sub.conversationId}-${stepIdx}`
          if (!this.seenStepKeys.has(qKey)) {
            const model = extractQuotaErrorModel(o.content), resetMs = parseResetDurationMs(o.content)
            this.emitSubagentEvent(qKey, `[Subagent · ${sub.role}] Quota exhausted, preparing to switch accounts...\n`, o)
            this.opts.onQuotaExhausted?.({ source: 'subagent-transcript', errorText: o.content, role: sub.role, conversationId: sub.conversationId, ...(model ? { model } : {}), ...(resetMs !== undefined ? { resetMs } : {}) })
          }
        }
      }
    }
  }

  snapshot(): SubagentSnapshot {
    const now = Date.now()
    const items: SubagentSnapshotItem[] = [
      ...[...this.trackedSubagents.values()].map((s) => ({
        conversationId: s.conversationId, role: s.role, typeName: s.typeName, ...(s.state === undefined ? {} : { state: s.state }),
        running: !s.terminal && now - s.lastAt <= SUBAGENT_LIVE_WINDOW_MS, lastAction: s.lastAction, startedAt: s.startedAt, lastAt: s.lastAt,
      })),
      ...this.taskActivity.snapshotItems(now, SUBAGENT_LIVE_WINDOW_MS),
    ]
    return { total: items.length, running: items.filter((i) => i.running).length, items }
  }
}
