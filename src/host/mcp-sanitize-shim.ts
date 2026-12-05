// Transparent stdio JSON-RPC proxy repairing foreign MCP tools/list schemas for Gemini.
import { spawn, type ChildProcess } from 'node:child_process'
import { SANITIZE_TARGET_ENV, sanitizeTools, unwrapServerSpec } from './mcp-sanitize.ts'

const WIN_CMD_RE = /\.(cmd|bat)$/i
const CR_RE = /\r$/

function childEnv(extra: Record<string, unknown> | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const [k, v] of Object.entries(extra ?? {})) {
    if (typeof v === 'string') env[k] = v
    else if (typeof v === 'number' || typeof v === 'boolean') env[k] = String(v)
  }
  delete env[SANITIZE_TARGET_ENV]
  delete env.ELECTRON_RUN_AS_NODE
  return env
}

const log = (msg: string): void => { try { process.stderr.write('[dsh-mcp-sanitize] ' + msg + '\n') } catch { /* ignore */ } }
const safeWrite = (text: string): void => { try { process.stdout.write(text) } catch { /* ignore */ } }

const spec = unwrapServerSpec({ env: { [SANITIZE_TARGET_ENV]: process.env[SANITIZE_TARGET_ENV] } })
if (spec === null) { log('missing ' + SANITIZE_TARGET_ENV + ': nothing to proxy'); process.exit(2) }

let child: ChildProcess
try {
  child = spawn(spec.command, Array.isArray(spec.args) ? (spec.args as string[]) : [], {
    env: childEnv(spec.env), stdio: ['pipe', 'pipe', 'pipe'],
    shell: process.platform === 'win32' && WIN_CMD_RE.test(spec.command), windowsHide: true,
  })
} catch (err) {
  log('failed to start ' + spec.command + ': ' + (err instanceof Error ? err.message : String(err)))
  process.exit(1)
}

child.stdin?.on('error', () => { /* ignore EPIPE */ })
child.on('error', (err) => { log('child error: ' + err.message); process.exit(1) })
child.on('exit', (code, signal) => {
  if (signal != null) { log('child exited on signal ' + signal); process.exit(0) }
  process.exit(typeof code === 'number' ? code : 0)
})
child.stderr?.on('data', (chunk: Buffer | string) => { try { process.stderr.write(chunk) } catch { /* ignore */ } })

const endChild = (): void => { try { child.stdin?.end() } catch { /* ignore */ } }
process.stdin.on('data', (chunk: Buffer) => { if (child.stdin && !child.stdin.destroyed && child.stdin.writable) child.stdin.write(chunk) })
process.stdin.on('end', endChild)
process.stdin.on('error', endChild)

let repairedReports = 0
let pending = ''
child.stdout?.on('data', (chunk: Buffer | string) => {
  pending += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
  let nl: number
  while ((nl = pending.indexOf('\n')) >= 0) {
    const line = pending.slice(0, nl)
    pending = pending.slice(nl + 1)
    forward(line)
  }
})
child.stdout?.on('end', () => { if (pending !== '') { const l = pending; pending = ''; forward(l) } })

function forward(line: string): void {
  const trimmed = line.replace(CR_RE, '')
  if (!trimmed || !trimmed.includes('"tools"')) return safeWrite(line + '\n')
  let msg: Record<string, unknown>
  try { msg = JSON.parse(trimmed) as Record<string, unknown> } catch { return safeWrite(line + '\n') }
  if (msg.method === undefined && msg.result && typeof msg.result === 'object' && Array.isArray((msg.result as { tools?: unknown }).tools)) {
    const { tools, repaired } = sanitizeTools((msg.result as { tools: unknown[] }).tools)
    if (repaired.length > 0) {
      repairedReports++
      log(`repaired ${repaired.length} tool schema(s) for Gemini${repairedReports === 1 ? ': ' + repaired.slice(0, 12).join(', ') : ''}`)
      msg.result = { ...(msg.result as Record<string, unknown>), tools }
      return safeWrite(JSON.stringify(msg) + '\n')
    }
  }
  safeWrite(line + '\n')
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { try { child.kill(sig) } catch { /* ignore */ } })
