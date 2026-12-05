import { execFile } from 'node:child_process'
import { ensureIsolatedKeychain } from '../runtime/agy/keychain.ts'

export { consoleOutputEncoding, decodeConsoleLine } from '../runtime/agy/console.ts'
export { agyBinCandidates, agyBinDiagnostics, binCandidates, compareVersions, isCmdShim, MIN_AGY_VERSION, parseVersion, resolveAgyBin, windowsQuote, type AgyBinDiagnostics } from '../runtime/agy/bin.ts'
export { isolatedHomeEnv, linuxDbusDisabledEnv, nodeScriptEnv, proxyEnvFor, withAgyQuietEnv } from '../runtime/agy/env.ts'
export { ensureIsolatedKeychain, purgeStaleIsolatedKeychain, repairMacSystemKeychain } from '../runtime/agy/keychain.ts'
export { ARGV_PROMPT_LIMIT, buildStreamInputLine, probeProcess, shouldUsePromptStdin, startAgyProcess, stripNulBytes, type RunOptions, type RunOutcome, type RunningProcess } from '../runtime/agy/process.ts'

const shSingleQuote = (val: string): string => `'${val.replace(/'/g, `'\\''`)}'`

export function openAccountTerminal(
  accDir: string,
  platform: NodeJS.Platform = process.platform,
  customRun?: (file: string, args: readonly string[], opts?: { windowsHide?: boolean }) => void,
): boolean {
  if (!accDir || /[\r\n\0]/.test(accDir)) return false
  const run = customRun ?? ((file: string, args: readonly string[], opts?: { windowsHide?: boolean }) => execFile(file, [...args], { windowsHide: opts?.windowsHide }, () => {}))
  if (platform === 'darwin') {
    ensureIsolatedKeychain(accDir, platform)
    const esc = `export HOME=${shSingleQuote(accDir)}; agy`.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    try { run('osascript', ['-e', `tell application "Terminal" to activate\ntell application "Terminal" to do script "${esc}"`]); return true } catch { return false }
  }
  if (platform === 'win32') {
    if (accDir.includes('"')) return false
    try { run('cmd.exe', ['/c', 'start', 'cmd.exe', '/k', `set "HOME=${accDir}" && set "USERPROFILE=${accDir}" && agy`], { windowsHide: true }); return true } catch { return false }
  }
  const cmd = `export HOME=${shSingleQuote(accDir)}; agy; exec bash`
  const candidates: Array<[string, string[]]> = [
    ['xdg-terminal-exec', ['bash', '-c', cmd]],
    ['x-terminal-emulator', ['-e', 'sh', '-c', `export HOME=${shSingleQuote(accDir)}; agy; exec sh`]],
    ['gnome-terminal', ['--', 'bash', '-c', cmd]], ['konsole', ['-e', 'bash', '-c', cmd]],
    ['xfce4-terminal', ['-x', 'bash', '-c', cmd]], ['alacritty', ['-e', 'bash', '-c', cmd]], ['xterm', ['-e', 'bash', '-c', cmd]],
  ]
  if (customRun !== undefined) {
    for (const [bin, args] of candidates) { try { run(bin, args); return true } catch {} }
    return false
  }
  const tryAt = (i: number): void => {
    const c = candidates[i]
    if (!c) return
    execFile(c[0], c[1], (e) => { if (e && (e as NodeJS.ErrnoException).code === 'ENOENT') tryAt(i + 1) }).unref?.()
  }
  tryAt(0)
  return true
}
