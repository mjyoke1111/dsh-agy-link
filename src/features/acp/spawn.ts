import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { stateDir } from '../../common/config.ts'
import type { PermissionMode } from '../../common/types.ts'
import { defaultMediaDir } from '../../host/media.ts'
import { defaultContextTransferDir } from '../../provider/context-delivery.ts'
import { isCmdShim, windowsQuote } from '../../runtime/agy/bin.ts'
import { nodeScriptEnv } from '../../runtime/agy/env.ts'

export interface AcpSpawnOptions { bin: string; cwd: string; env?: NodeJS.ProcessEnv }
export interface AcpArgsOptions { permissionMode: PermissionMode; sandbox?: boolean; agent?: string; addDirs?: readonly string[] }

const NODE_SCRIPT_RE = /\.(?:m?js|cjs)$/i

export function buildAcpSpawnArgs(opts: AcpArgsOptions, logFile: string): string[] {
  const args = ['acp', '--disable-telemetry']
  if (opts.permissionMode === 'skip') args.push('--dangerously-skip-permissions')
  if (opts.sandbox) args.push('--sandbox')
  if (opts.agent?.trim()) args.push('--agent', opts.agent.trim())
  const baseState = stateDir()
  const dirs = new Set<string>([defaultContextTransferDir(baseState), defaultMediaDir(baseState)])
  for (const d of opts.addDirs ?? []) if (d.trim()) dirs.add(d.trim())
  for (const dir of dirs) { try { mkdirSync(dir, { recursive: true }); args.push('--add-dir', dir) } catch { /* ignore */ } }
  try { mkdirSync(dirname(logFile), { recursive: true }); args.push('--log-file', logFile) } catch { /* ignore */ }
  return args
}

export function resolveAcpLogFile(explicit?: string, logDir?: string): string {
  if (explicit) return explicit
  const dir = logDir || join(stateDir(), 'logs')
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '')
  return join(dir, `acp-${stamp}-${Math.random().toString(36).slice(2, 8)}.log`)
}

export function spawnAcpChild(opts: AcpSpawnOptions, args: readonly string[], env: NodeJS.ProcessEnv): ChildProcess {
  const isWin = process.platform === 'win32', detached = !isWin, stdio: ['pipe', 'pipe', 'pipe'] = ['pipe', 'pipe', 'pipe']
  if (isWin && isCmdShim(opts.bin)) {
    return spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', [opts.bin, ...args].map(windowsQuote).join(' ')], {
      cwd: opts.cwd, env, stdio, windowsVerbatimArguments: true, windowsHide: true,
    })
  }
  if (NODE_SCRIPT_RE.test(opts.bin)) {
    return spawn(process.execPath, [opts.bin, ...args], { cwd: opts.cwd, env: nodeScriptEnv(env), stdio, windowsHide: true, detached })
  }
  return spawn(opts.bin, [...args], { cwd: opts.cwd, env, stdio, windowsHide: true, detached })
}
