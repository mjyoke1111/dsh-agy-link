import type { AgyGenerateOptions, BridgeLease } from '../common/protocol.ts'
import type { BackgroundTurnObserver } from '../common/background-types.ts'
import type { ManagedAccount, ModelFamily } from '../common/pool-types.ts'
import type { PluginConfig } from '../common/types.ts'
import type { ModelCatalog } from '../host/models.ts'
import type { SessionStore } from '../host/sessions.ts'
import type { AccountPoolManager } from '../host/pool.ts'
import type { RunRecording } from '../host/recording.ts'
import type { RunRegistry } from '../host/run-registry.ts'
import type { StreamJsonParser } from '../host/parser.ts'
import type { ImageRefLike } from '../host/media.ts'
import type { AcpSessionNotice, AttemptDeps, AttemptInput, AttemptSlot } from './attempt.ts'

export interface AgyAdapterDeps {
  enterBridgeStep?: (options: AgyGenerateOptions) => BridgeLease | undefined
  getConfig: () => PluginConfig
  catalog: ModelCatalog
  store: SessionStore
  pool?: AccountPoolManager
  bin: () => string | null
  acquire: (signal?: AbortSignal) => Promise<() => void>
  log?: (msg: string, level?: 'info' | 'warn') => void
  refreshQuota?: () => Promise<void>
  onAccountUsed?: (accountId: string, family: ModelFamily) => void
  ensureFreshToken?: (account: ManagedAccount) => Promise<boolean>
  runs: RunRegistry
  isMirrorToolAvailable?: (sessionId?: string) => boolean
  sessionCwd?: (sessionId: string) => string | undefined
  sessionGoal?: (sessionId: string) => { goalId: string; revision: number } | null | undefined
  sessionPlanMode?: (sessionId: string) => boolean | undefined
  consumeForcedPlanMode?: (sessionId: string) => boolean
  sessionPendingModel?: (sessionId: string) => string | undefined
  onRun?: (info: {
    processOk: boolean; processCode: string; toolErrors: readonly string[]
    durationMs: number; model: string; tokenSpeed: ReturnType<RunRecording['speedStats']>
  }) => void
  readImage?: (ref: ImageRefLike) => Promise<Uint8Array | null>
  onParser?: (parser: StreamJsonParser) => void
  getMediaBaseUrl?: () => string | null
  syncSessionModel?: (sessionId: string, model: string, effort?: string) => void
  effortUnsupported?: () => readonly string[]
  onEffortUnsupported?: (model: string) => void
  runAcp?: (deps: AttemptDeps, input: AttemptInput, slot: AttemptSlot) => Promise<RunRecording | null>
  bindBridgeRoute?: (processRoute: string, stepRoute: string) => () => void
  agyVersion?: () => string | null
  resolveAgyVersion?: () => Promise<string | null>
  backgroundObserver?: BackgroundTurnObserver
  appendAcpNotice?: (sessionKey: string, notice: AcpSessionNotice) => void
  noteAcpReport?: (sessionKey: string, text: string, seq: number) => void
  reinstallCredentialSlot?: (account: ManagedAccount) => boolean
}
