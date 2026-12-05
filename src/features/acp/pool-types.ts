import type { PluginConfig } from '../../common/types.ts'
import type { AcpProcess, AcpProcessOptions } from './client.ts'
import type { StrayDeps } from './strays.ts'

export interface AcpDrainSession { acpSessionId: string; sessionKey: string }
export interface AcpDrainExpiredInfo { keys: readonly string[]; sessions: readonly string[]; targets: readonly AcpDrainSession[]; reason: string }
export interface AcpDrainClosedInfo extends AcpDrainExpiredInfo { expired: boolean }

export interface AcpPoolOptions {
  bin: () => string | null
  cfg: () => PluginConfig
  log?: (msg: string) => void
  maxProcesses?: number
  maxScopedProcesses?: number
  idleTtlMs?: number
  createProcess?: (opts: AcpProcessOptions) => AcpProcess
  onDrainExpired?: (info: AcpDrainExpiredInfo) => void
  onDrainClosed?: (info: AcpDrainClosedInfo) => void
  onIdle?: () => void
  isArchived?: (sessionKey: string) => boolean
  strays?: StrayDeps | null
}

export interface DrainingEntry {
  id: string; key: string; proc: AcpProcess; startedAt: number; deadline: number; reason: string; sessions: readonly AcpDrainSession[]
}

export interface RetainedSession { acpSessionId: string; sessionKey: string; count: number }
