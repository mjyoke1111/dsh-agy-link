// Loopback/desktop-only local OS file opener (`POST /plugins/agy-link/open`).
import { realpathSync } from 'node:fs'
import { extname } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { statSafe } from '../common/fast-io.ts'
import { isRemoteOpenBlocked, type ConnectionTrustLike, type HttpRequestLike, type HttpResponseLike } from './media-http.ts'

export interface OpenFileDeps {
  resolveLocalMediaPath: (rawPath: string, workspaceRoots?: string | readonly string[]) => string | null
  isConfinementAllowed: (filePath: string, workspaceRoots?: string | readonly string[]) => boolean
  isDisallowedAbsoluteTarget?: (rawPath: string, workspaceRoots?: string | readonly string[]) => boolean
}

const DANGEROUS_OPEN_EXTS = new Set([
  '.exe', '.bat', '.cmd', '.com', '.msi', '.msix', '.msp', '.msc', '.ps1', '.psm1', '.psd1',
  '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.scr', '.pif', '.hta',
  '.cpl', '.lnk', '.url', '.reg', '.scf', '.appref-ms', '.settingcontent-ms', '.library-ms',
  '.sh', '.bash', '.zsh', '.command', '.app', '.desktop', '.terminal', '.scpt', '.applescript',
  '.dmg', '.pkg', '.iso', '.vhd', '.vhdx', '.chm', '.py', '.pyw',
  '.action', '.workflow', '.apk', '.jar', '.dll', '.sys', '.drv', '.docm', '.xlsm', '.pptm',
])
const TEXT_OPEN_EXTS = new Set(['.md', '.txt', '.json', '.jsonl', '.yaml', '.yml', '.ts', '.js', '.py', '.gd', '.log'])

const jsonRes = (res: HttpResponseLike, status: number, body: unknown): void => {
  res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body))
}

export function spawnDetachedOpener(command: string, args: readonly string[], spawnImpl: typeof spawn = spawn): boolean {
  try {
    const child = spawnImpl(command, [...args], { detached: true, stdio: 'ignore' })
    child.on('error', () => {})
    child.unref()
    return true
  } catch { return false }
}

export function executeOpenInSystem(
  targetPath: string, reveal = false, opener: typeof spawnDetachedOpener = spawnDetachedOpener,
): { ok: boolean; error?: string } {
  try {
    if (!statSafe(targetPath)) return { ok: false, error: 'target does not exist: ' + targetPath }
    if (process.platform === 'darwin') {
      return opener('open', reveal ? ['-R', targetPath] : [targetPath]) ? { ok: true } : { ok: false, error: 'failed to launch the system opener' }
    }
    if (process.platform === 'win32') {
      if (reveal) return opener('explorer.exe', [`/select,${targetPath}`]) ? { ok: true } : { ok: false, error: 'failed to launch explorer.exe' }
      try {
        const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -LiteralPath $env:AGY_OPEN_TARGET -ErrorAction Stop'], {
          timeout: 4000, encoding: 'utf-8', windowsHide: true, env: { ...process.env, AGY_OPEN_TARGET: targetPath },
        })
        if (res.status === 0) return { ok: true }
      } catch { /* fall back */ }
      if (TEXT_OPEN_EXTS.has(extname(targetPath).toLowerCase()) && opener('notepad.exe', [targetPath])) return { ok: true }
      return opener('explorer.exe', [`/select,${targetPath}`]) ? { ok: true } : { ok: false, error: 'failed to launch explorer.exe' }
    }
    return opener('xdg-open', [targetPath]) ? { ok: true } : { ok: false, error: 'failed to launch xdg-open' }
  } catch (err) { return { ok: false, error: String(err) } }
}

export function handleOpenFileWithDeps(
  req: HttpRequestLike, res: HttpResponseLike, deps: OpenFileDeps,
  opts: { workspaceRoots?: string | readonly string[]; connection?: ConnectionTrustLike } = {},
): void {
  if ((req.method ?? 'GET').toUpperCase() !== 'POST') return jsonRes(res, 405, { error: 'POST only' })
  const authRejection = opts.connection?.requestRejection({ headers: req.headers ?? {} })
  if (authRejection !== undefined) return jsonRes(res, authRejection, { ok: false, error: authRejection === 401 ? 'authentication required' : 'cross-origin open denied' })
  if (isRemoteOpenBlocked(req)) return jsonRes(res, 403, { ok: false, error: 'cross-origin or remote open denied: host desktop launch is disabled for remote browsers' })

  let targetPath = '', reveal = false
  try {
    const u = new URL(req.url ?? '', 'http://localhost')
    targetPath = u.searchParams.get('path') ?? u.searchParams.get('url') ?? ''
    reveal = u.searchParams.get('reveal') === '1' || u.searchParams.get('reveal') === 'true'
  } catch { return jsonRes(res, 400, { ok: false, error: 'invalid url' }) }
  if (!targetPath) return jsonRes(res, 400, { ok: false, error: 'missing path query parameter' })
  if (deps.isDisallowedAbsoluteTarget?.(targetPath, opts.workspaceRoots)) return jsonRes(res, 403, { ok: false, error: 'access denied: path outside allowed workspace roots' })

  const filePath = deps.resolveLocalMediaPath(targetPath, opts.workspaceRoots)
  if (!filePath) return jsonRes(res, 404, { ok: false, error: 'file not found' })
  if (!deps.isConfinementAllowed(filePath, opts.workspaceRoots)) return jsonRes(res, 403, { ok: false, error: 'access denied: path outside allowed workspace roots' })

  let realTarget = filePath
  try { realTarget = realpathSync(filePath) } catch { /* ignore */ }
  if (!reveal && (DANGEROUS_OPEN_EXTS.has(extname(filePath).toLowerCase()) || DANGEROUS_OPEN_EXTS.has(extname(realTarget).toLowerCase()))) {
    return jsonRes(res, 403, { ok: false, error: 'access denied: executable file type requires reveal=1' })
  }
  const result = executeOpenInSystem(filePath, reveal)
  if (!result.ok) return jsonRes(res, 500, { ok: false, error: result.error })
  jsonRes(res, 200, { ok: true, path: filePath, revealed: reveal })
}
