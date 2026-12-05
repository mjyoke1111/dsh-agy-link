import { readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { statSafe } from '../../common/fast-io.ts'
import type { PluginConfig } from '../../common/types.ts'

const IS_WIN = process.platform === 'win32'
export const MIN_AGY_VERSION = '1.1.8'

export function binCandidates(dir: string, platform: string = process.platform): string[] {
  return (platform === 'win32' ? ['.exe', '.cmd', '.bat'] : ['']).map((e) => join(dir, 'agy' + e))
}

export const isCmdShim = (bin: string): boolean => /\.(cmd|bat)$/i.test(bin)

export function windowsQuote(arg: string): string {
  if (!/[ \t\n\v"]/.test(arg)) return arg
  const escaped = arg.replace(/(\\+)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')
  return '"' + escaped.replace(/"/g, '\\"') + '"'
}

const WIN_LOCAL = [
  ['agy', 'bin', 'agy.exe'], ['agy', 'bin', 'agy.cmd'], ['agy', 'bin', 'agy.bat'], ['agy', 'agy.exe'],
  ['Programs', 'agy', 'agy.exe'], ['Programs', 'agy', 'bin', 'agy.exe'],
  ['Microsoft', 'WinGet', 'Links', 'agy.exe'], ['pnpm', 'agy.cmd'], ['pnpm', 'agy.exe'],
] as const
const WIN_HOME = [
  ['.local', 'bin', 'agy.exe'], ['.local', 'bin', 'agy.cmd'], ['.bun', 'bin', 'agy.exe'],
  ['.cargo', 'bin', 'agy.exe'], ['scoop', 'shims', 'agy.exe'],
] as const
const UNIX_HOME = [
  ['.local', 'bin', 'agy'], ['.bun', 'bin', 'agy'], ['.cargo', 'bin', 'agy'],
  ['.local', 'share', 'pnpm', 'agy'], ['Library', 'pnpm', 'agy'], ['.yarn', 'bin', 'agy'],
  ['.npm-global', 'bin', 'agy'], ['.volta', 'bin', 'agy'], ['.asdf', 'shims', 'agy'], ['.nix-profile', 'bin', 'agy'],
] as const
const UNIX_FNM = [
  ['.local', 'share', 'fnm', 'current', 'bin', 'agy'], ['.fnm', 'current', 'bin', 'agy'],
  ['Library', 'Application Support', 'fnm', 'current', 'bin', 'agy'],
] as const

export function agyBinCandidates(cfg: PluginConfig): string[] {
  const out: string[] = cfg.agyBin !== '' ? [cfg.agyBin] : []
  for (const dir of (process.env.PATH ?? '').split(delimiter)) if (dir !== '') out.push(...binCandidates(dir))
  const home = homedir()
  if (IS_WIN) {
    const local = process.env.LOCALAPPDATA ?? ''
    const appData = process.env.APPDATA ?? ''
    if (local !== '') for (const p of WIN_LOCAL) out.push(join(local, ...p))
    if (appData !== '') out.push(join(appData, 'npm', 'agy.cmd'), join(appData, 'Roaming', 'npm', 'agy.cmd'))
    for (const p of WIN_HOME) out.push(join(home, ...p))
  } else {
    out.push(
      join(home, ...UNIX_HOME[0]), '/usr/local/bin/agy', '/opt/homebrew/bin/agy', '/opt/homebrew/sbin/agy',
      '/home/linuxbrew/.linuxbrew/bin/agy', ...UNIX_HOME.slice(1).map((p) => join(home, ...p)), '/run/current-system/sw/bin/agy',
    )
    const nvmDir = join(home, '.nvm', 'versions', 'node')
    if (statSafe(nvmDir) !== null) {
      try { for (const v of readdirSync(nvmDir)) out.push(join(nvmDir, v, 'bin', 'agy')) } catch {}
    }
    for (const p of UNIX_FNM) out.push(join(home, ...p))
  }
  return out
}

export interface AgyBinDiagnostics { probed: string[]; configured: string; installHint: string }

export function agyBinDiagnostics(cfg: PluginConfig): AgyBinDiagnostics {
  return {
    probed: agyBinCandidates(cfg),
    configured: cfg.agyBin,
    installHint: 'the official installer defaults to ' + (IS_WIN
      ? join(process.env.LOCALAPPDATA ?? '%LOCALAPPDATA%', 'agy', 'bin', 'agy.exe')
      : join(homedir(), '.local', 'bin', 'agy')),
  }
}

export function resolveAgyBin(cfg: PluginConfig): string | null {
  let shimHit: string | null = null
  for (const c of agyBinCandidates(cfg)) {
    if (statSafe(c) === null) continue
    if (!isCmdShim(c)) return c
    if (shimHit === null) shimHit = c
  }
  return shimHit
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

export const parseVersion = (out: string): string | null => /(\d+\.\d+\.\d+)/.exec(out)?.[1] ?? null
