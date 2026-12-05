import { spawn, type ChildProcess } from 'node:child_process'
import { IDLE_BACKGROUND_GRACE_MS, WATCHDOG_GRACE_MS } from '../../common/timeouts.ts'
import { preemptAgyAutoUpdate } from './auto-updater.ts'
import { isCmdShim, windowsQuote } from './bin.ts'
import { consoleOutputEncoding, makeLineDecoder } from './console.ts'
import { nodeScriptEnv, withAgyQuietEnv } from './env.ts'
import { backgroundTasksFrom } from './idle-line.ts'
import { touchAgyProcess, trackAgyProcess, untrackAgyProcess } from './reaper.ts'

const IS_WIN = process.platform === 'win32'
export const ARGV_PROMPT_LIMIT = 24_000
const escalating = new WeakSet<ChildProcess>()
const NOISE_TOKENS = [
  'fetchAvailableModels', 'loadCodeAssist', 'token refreshed', 'FetchConfig', 'ListExperiments',
  'daily-cloudcode-pa.googleapis.com', 'http_helpers.go', 'Reloading system slash commands', 'Slash commands unchanged',
]

export interface RunOutcome {
  code: number | null; signal: NodeJS.Signals | null; timedOut: boolean; aborted: boolean; capped: boolean
  idleGraceTerminated?: boolean; stdout: string; stderrTail: string; durationMs: number
}
export interface RunOptions {
  bin: string; args: readonly string[]; cwd?: string; timeoutMs?: number; maxTurnMs?: number
  signal?: AbortSignal; env?: NodeJS.ProcessEnv; onLine?: (line: string) => void
  keepStdin?: boolean; stdinPayload?: string; stderrKeepalive?: boolean
  preemptAutoUpdate?: boolean; idleGraceMs?: number; reaper?: boolean; idleKillMs?: number
}
export interface RunningProcess {
  child: ChildProcess; outcome: Promise<RunOutcome>
  kill(reason: 'timeout' | 'abort' | 'quota'): void
  noteActivity(budgetMs?: number): void
  exemptIdleGrace(exempt: boolean): void
}
interface RunState {
  stdout: string; stderr: string; pending: string; timedOut: boolean; aborted: boolean; capped: boolean; settled: boolean
  idleBudgetMs: number | undefined; watchdog: NodeJS.Timeout | null; watchdogGraceUsed: boolean
  turnCap: NodeJS.Timeout | null; idleGraceTimer: NodeJS.Timeout | null
  idleGraceTerminated: boolean; idleGraceExempt: boolean; idleObserved: boolean; idleBackgroundTasks: number | null
}

export const buildStreamInputLine = (prompt: string): string => JSON.stringify({ event: 'user', message: { role: 'user', content: prompt } }) + '\n'
export const stripNulBytes = (text: string): string => (text.includes('\u0000') ? text.split('\u0000').join('') : text)
export const isBackgroundStderrNoise = (line: string): boolean =>
  NOISE_TOKENS.some((t) => line.includes(t)) || (line.includes('run.go:') && /retrying in|RESOURCE_EXHAUSTED|code 429/i.test(line))
export function shouldUsePromptStdin(argsWithPrompt: readonly string[]): boolean {
  let size = 0
  for (const a of argsWithPrompt) size += a.length + 1
  return size > ARGV_PROMPT_LIMIT
}

export function killTree(child: ChildProcess, opts: { escalateMs?: number } = {}): void {
  if (child.pid === undefined) return
  if (IS_WIN) {
    try { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {}) }
    catch { try { child.kill() } catch {} }
    return
  }
  const pid = child.pid
  let grouped = true
  try { process.kill(-pid, 'SIGTERM') } catch { grouped = false; try { child.kill('SIGTERM') } catch { return } }
  if (escalating.has(child)) return
  escalating.add(child)
  const escalate = setTimeout(() => {
    if (grouped) try { process.kill(-pid, 'SIGKILL') } catch {}
    try { child.kill('SIGKILL') } catch {}
  }, opts.escalateMs ?? 3000)
  escalate.unref?.()
  child.once('exit', () => { clearTimeout(escalate); escalating.delete(child) })
}

function drainLines(buf: string, onLine: (line: string) => void): string {
  let start = 0
  for (let nl = buf.indexOf('\n', start); nl >= 0; nl = buf.indexOf('\n', start)) {
    onLine(buf.slice(start, nl > start && buf.charCodeAt(nl - 1) === 13 ? nl - 1 : nl))
    start = nl + 1
  }
  return start === 0 ? buf : buf.slice(start)
}

function clearTimers(state: RunState): void {
  if (state.watchdog) clearTimeout(state.watchdog)
  if (state.turnCap) clearTimeout(state.turnCap)
  if (state.idleGraceTimer) { clearTimeout(state.idleGraceTimer); state.idleGraceTimer = null }
}

function armIdleGrace(child: ChildProcess, opts: RunOptions, state: RunState): void {
  if (state.idleGraceTimer !== null || state.settled || (state.idleBackgroundTasks ?? 0) > 0) return
  const graceMs = opts.idleGraceMs ?? IDLE_BACKGROUND_GRACE_MS
  if (graceMs <= 0) return
  state.idleGraceTimer = setTimeout(() => {
    state.idleGraceTimer = null
    if (state.settled) return
    if (state.idleGraceExempt) { armIdleGrace(child, opts, state); return }
    state.idleGraceTerminated = true; killTree(child)
  }, graceMs)
  state.idleGraceTimer.unref?.()
}

function makeRefreshWatchdog(child: ChildProcess, state: RunState): () => void {
  const arm = (budgetMs: number): void => {
    if (state.watchdog) clearTimeout(state.watchdog)
    state.watchdog = setTimeout(() => {
      if (!state.watchdogGraceUsed) { state.watchdogGraceUsed = true; arm(Math.min(budgetMs, WATCHDOG_GRACE_MS)); return }
      state.timedOut = true; killTree(child)
    }, budgetMs)
  }
  return () => {
    if (!state.idleBudgetMs || state.idleBudgetMs <= 0 || state.settled) return
    state.watchdogGraceUsed = false; arm(state.idleBudgetMs)
  }
}

function attachStreams(child: ChildProcess, opts: RunOptions, state: RunState, refreshWatchdog: () => void) {
  const enc = consoleOutputEncoding(), stdoutDecoder = makeLineDecoder(enc), stderrDecoder = makeLineDecoder(enc)
  child.stdout?.on('data', (chunk: Buffer) => {
    refreshWatchdog()
    if (opts.reaper && child.pid !== undefined) touchAgyProcess(child.pid)
    if (state.idleGraceTimer !== null) { clearTimeout(state.idleGraceTimer); state.idleGraceTimer = null }
    state.idleObserved = false
    const text = stdoutDecoder.push(chunk)
    if (text === '') return
    state.stdout += text
    if (state.stdout.length > 4_000_000) state.stdout = state.stdout.slice(-2_000_000)
    state.pending = drainLines(state.pending + text, (line) => opts.onLine?.(line))
  })
  let stderrBuf = ''
  const onStderrLine = (line: string): void => {
    if (line === '') return
    if (/root agent idle;\s*waiting/i.test(line)) {
      state.idleObserved = true
      const waiting = backgroundTasksFrom(line)
      if (waiting !== null) state.idleBackgroundTasks = waiting
      armIdleGrace(child, opts, state)
    } else if (opts.stderrKeepalive && !isBackgroundStderrNoise(line)) {
      refreshWatchdog()
      if (opts.reaper && child.pid !== undefined) touchAgyProcess(child.pid)
    }
  }
  child.stderr?.on('data', (chunk: Buffer) => {
    const text = stderrDecoder.push(chunk)
    if (text === '') return
    state.stderr = (state.stderr + text).slice(-4096)
    stderrBuf = drainLines(stderrBuf + text, onStderrLine)
    if (stderrBuf !== '' && /root agent idle;\s*waiting/i.test(stderrBuf) && backgroundTasksFrom(stderrBuf) !== null) { onStderrLine(stderrBuf); stderrBuf = '' }
  })
  child.stderr?.on('end', () => { if (stderrBuf !== '') { onStderrLine(stderrBuf.replace(/\r$/, '')); stderrBuf = '' } })
  return { stdoutDecoder, stderrDecoder }
}

function spawnAgyChild(opts: RunOptions, env: NodeJS.ProcessEnv, isNode: boolean): ChildProcess {
  if (IS_WIN && isCmdShim(opts.bin)) {
    return spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', [opts.bin, ...opts.args].map(windowsQuote).join(' ')],
      { cwd: opts.cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsVerbatimArguments: true, windowsHide: true })
  }
  return isNode
    ? spawn(process.execPath, [opts.bin, ...opts.args], { cwd: opts.cwd, env: nodeScriptEnv(env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    : spawn(opts.bin, opts.args, { cwd: opts.cwd, env, detached: !IS_WIN, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
}

export function startAgyProcess(opts: RunOptions): RunningProcess {
  const started = Date.now(), isNode = /\.(mjs|js|cjs)$/i.test(opts.bin), env = withAgyQuietEnv(opts.env ?? process.env)
  if (opts.preemptAutoUpdate !== false && !isNode) preemptAgyAutoUpdate(env)
  const child = spawnAgyChild(opts, env, isNode)
  if (opts.reaper && child.pid !== undefined) {
    trackAgyProcess({ pid: child.pid, ...(opts.idleKillMs !== undefined && { idleKillMs: opts.idleKillMs }), kill: () => killTree(child) })
  }
  const state: RunState = {
    stdout: '', stderr: '', pending: '', timedOut: false, aborted: false, capped: false, settled: false,
    idleBudgetMs: opts.timeoutMs, watchdog: null, watchdogGraceUsed: false, turnCap: null,
    idleGraceTimer: null, idleGraceTerminated: false, idleGraceExempt: false, idleObserved: false, idleBackgroundTasks: null,
  }
  child.stdin?.on('error', () => {})
  if (opts.stdinPayload !== undefined) { try { child.stdin?.write(opts.stdinPayload); child.stdin?.end() } catch {} }
  else if (!opts.keepStdin) { try { child.stdin?.end() } catch {} }

  const refreshWatchdog = makeRefreshWatchdog(child, state)
  refreshWatchdog()
  if (opts.maxTurnMs !== undefined && opts.maxTurnMs > 0) {
    state.turnCap = setTimeout(() => { state.capped = true; killTree(child) }, opts.maxTurnMs); state.turnCap.unref?.()
  }
  const onAbort = () => { state.aborted = true; killTree(child) }
  opts.signal?.addEventListener('abort', onAbort, { once: true })
  const decoders = attachStreams(child, opts, state, refreshWatchdog)

  const outcome = new Promise<RunOutcome>((resolve) => {
    let exitFallback: NodeJS.Timeout | null = null
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (state.settled) return
      state.settled = true
      if (opts.reaper && child.pid !== undefined) untrackAgyProcess(child.pid)
      if (exitFallback) { clearTimeout(exitFallback); exitFallback = null }
      clearTimers(state); opts.signal?.removeEventListener('abort', onAbort)
      const stdoutTail = decoders.stdoutDecoder.flush()
      if (stdoutTail !== '') { state.stdout += stdoutTail; state.pending += stdoutTail }
      const stderrTail = decoders.stderrDecoder.flush()
      if (stderrTail !== '') state.stderr = (state.stderr + stderrTail).slice(-4096)
      if (state.pending !== '') { opts.onLine?.(state.pending); state.pending = '' }
      resolve({
        code, signal, timedOut: state.timedOut, aborted: state.aborted, capped: state.capped,
        idleGraceTerminated: state.idleGraceTerminated, stdout: state.stdout, stderrTail: state.stderr, durationMs: Date.now() - started,
      })
    }
    child.on('close', finish)
    child.on('exit', (code, signal) => { if (!state.settled && !exitFallback) { exitFallback = setTimeout(() => finish(code, signal), 1500); exitFallback.unref?.() } })
    child.on('error', (err) => { state.stderr = (state.stderr + String(err)).slice(-4096); finish(null, null) })
  })

  return {
    child, outcome,
    noteActivity: (budgetMs?: number) => { if (budgetMs !== undefined) state.idleBudgetMs = budgetMs; refreshWatchdog() },
    exemptIdleGrace: (exempt: boolean) => {
      state.idleGraceExempt = exempt
      if (exempt && state.idleGraceTimer !== null) { clearTimeout(state.idleGraceTimer); state.idleGraceTimer = null }
      else if (!exempt && state.idleObserved) armIdleGrace(child, opts, state)
    },
    kill: (reason) => {
      if (reason === 'timeout') state.timedOut = true; else if (reason === 'abort') state.aborted = true
      clearTimers(state); killTree(child)
    },
  }
}

export const probeProcess = (
  bin: string, args: readonly string[], timeoutMs = 30_000, signal?: AbortSignal, env?: NodeJS.ProcessEnv, preemptAutoUpdate?: boolean,
): Promise<RunOutcome> => startAgyProcess({ bin, args, timeoutMs, signal, env, preemptAutoUpdate }).outcome
