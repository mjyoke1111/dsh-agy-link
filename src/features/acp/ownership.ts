import { join } from 'node:path'
import { stateDir } from '../../common/config.ts'

export const ACP_LOG_FILE_FLAG = '--log-file'
const QUOTED_ARG_RE = /^"([^"]*)"|^'([^']*)'/
const BARE_ARG_RE = /^(\S+)/
const ACP_WORD_RE = /\bacp\b/i
const TRAILING_SLASH_RE = /\/+$/

export function parseAcpLogFileArg(commandLine: string): string | undefined {
  if (typeof commandLine !== 'string') return undefined
  const at = commandLine.indexOf(ACP_LOG_FILE_FLAG)
  if (at < 0) return undefined
  const rest = commandLine.slice(at + ACP_LOG_FILE_FLAG.length).trim()
  if (rest === '' || rest.startsWith('-')) return undefined
  const quoted = QUOTED_ARG_RE.exec(rest)
  if (quoted !== null) { const value = quoted[1] ?? quoted[2] ?? ''; return value === '' ? undefined : value }
  return BARE_ARG_RE.exec(rest)?.[1]
}

const normalizePath = (p: string): string => p.replace(/\\/g, '/').replace(TRAILING_SLASH_RE, '')

export const ownedAcpLogDir = (): string => join(stateDir(), 'logs')

export function isOwnedAcpCommandLine(commandLine: string, logDir = ownedAcpLogDir()): boolean {
  const logFile = parseAcpLogFileArg(commandLine)
  return logFile !== undefined && normalizePath(logFile).startsWith(`${normalizePath(logDir)}/`)
}

export function isForeignAcpCommandLine(commandLine: string, logDir = ownedAcpLogDir()): boolean {
  return ACP_WORD_RE.test(commandLine) && !isOwnedAcpCommandLine(commandLine, logDir) && parseAcpLogFileArg(commandLine) !== undefined
}
