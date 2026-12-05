import { execFile, execFileSync, spawn } from 'node:child_process'

export interface ProcessRow { pid: number; parentPid: number; startedAtMs: number; commandLine: string }

const WIN_IMAGE_FILTER = "Name='node.exe' OR Name='cmd.exe' OR Name='npx.exe' OR Name='agy.exe' OR Name='agy'"
const winProcessArgs = (): string[] => [
  '-NoProfile', '-NonInteractive', '-Command',
  `Get-CimInstance Win32_Process -Filter "${WIN_IMAGE_FILTER}" | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json -Compress`,
]

export function parseCimDate(value: unknown): number {
  if (typeof value !== 'string' || value === '') return 0
  const ms = /^\/Date\((-?\d+)\)\/$/.exec(value)
  const n = ms ? Number(ms[1]) : Date.parse(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

export function parseWinProcessOutput(out: string): ProcessRow[] {
  const trimmed = out.trim()
  if (trimmed === '') return []
  const parsed = JSON.parse(trimmed) as unknown
  const rows: ProcessRow[] = []
  for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
    const rec = item as Record<string, unknown>
    const pid = Number(rec.ProcessId)
    const parentPid = Number(rec.ParentProcessId)
    if (!Number.isInteger(pid) || !Number.isInteger(parentPid)) continue
    rows.push({ pid, parentPid, startedAtMs: parseCimDate(rec.CreationDate), commandLine: typeof rec.CommandLine === 'string' ? rec.CommandLine : '' })
  }
  return rows
}

export function parsePosixProcessOutput(out: string): ProcessRow[] {
  const rows: ProcessRow[] = []
  for (const line of out.split('\n')) {
    const m = /^(\d+)\s+(\d+)\s+(.{24})\s(.*)$/.exec(line.trim())
    if (!m) continue
    const started = Date.parse(m[3]!.trim())
    rows.push({ pid: Number(m[1]), parentPid: Number(m[2]), startedAtMs: Number.isFinite(started) ? started : 0, commandLine: m[4] ?? '' })
  }
  return rows
}

const tableSpec = () => process.platform === 'win32'
  ? { file: 'powershell.exe', args: winProcessArgs(), parse: parseWinProcessOutput }
  : { file: 'ps', args: ['-eo', 'pid=,ppid=,lstart=,command='], parse: parsePosixProcessOutput }

export function readProcessTable(timeoutMs = 8_000): ProcessRow[] {
  const { file, args, parse } = tableSpec()
  try { return parse(execFileSync(file, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true })) }
  catch { return [] }
}

export function readProcessTableAsync(timeoutMs = 8_000): Promise<ProcessRow[]> {
  const { file, args, parse } = tableSpec()
  return new Promise((resolve) => {
    execFile(file, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
      if (err) { resolve([]); return }
      try { resolve(parse(stdout)) } catch { resolve([]) }
    })
  })
}

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true }
  catch (err) { return (err as NodeJS.ErrnoException)?.code === 'EPERM' }
}

export function terminatePid(pid: number, opts: { escalateMs?: number } = {}): NodeJS.Timeout | null {
  if (!Number.isInteger(pid) || pid <= 0) return null
  if (process.platform === 'win32') {
    try { spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {}) } catch {}
    return null
  }
  try { process.kill(pid, 'SIGTERM') } catch { return null }
  const escalate = setTimeout(() => { try { process.kill(pid, 'SIGKILL') } catch {} }, opts.escalateMs ?? 3_000)
  escalate.unref?.()
  return escalate
}
