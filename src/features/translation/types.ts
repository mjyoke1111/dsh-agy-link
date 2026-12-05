import { PROVIDER_ID, type PluginConfig } from '../../common/types.ts'
import type { Catalog } from '../../host/models.ts'

export const TRANSLATION_RECORD_TYPE = 'plugin:agy-link/translation'
export const MAX_CACHE_ENTRIES = 200
export const MIN_TEXT_LIMIT = 200

export interface TranslationRecord {
  version: 1; turn: number | null; sourceTurn?: number; anchorSeq: number; text: string; original?: string
  model: string; effort: string; provider: typeof PROVIDER_ID; durationMs: number; createdAt: number
  messageId?: string; accountId?: string; sourceModel?: string
}

export interface TranslateRequest {
  text: string; sessionId?: string; model?: string; effort?: string; targetLanguage?: string; force?: boolean
}

export type TranslateFailureCode =
  | 'EMPTY_TEXT' | 'NO_ACCOUNT' | 'TIMEOUT' | 'ABORTED' | 'AGY_ERROR'
  | 'AUX_DISABLED' | 'SESSION_UNAVAILABLE' | 'TURN_NOT_FOUND' | 'MESSAGE_NOT_FOUND' | 'TRANSIENT'

export interface TranslateResult {
  ok: boolean; text: string; model: string; effort: string; cached: boolean; durationMs: number
  recordSeq?: number | null; turn?: number; accountId?: string; error?: string; code?: TranslateFailureCode
}

export interface TranslateTarget { model: string; effort: string }
export interface SessionEventLike { type: string; seq?: number; data?: unknown }

export interface TranslationSessionLike {
  id?: string
  log?: readonly SessionEventLike[]
  events?: readonly SessionEventLike[]
  snapshotEvents?: (fromSeq?: unknown, toSeqExclusive?: unknown) => readonly SessionEventLike[]
  ownEvents?: () => readonly SessionEventLike[]
}

export interface TranslationSetupInput { sessionId: string; cwd?: string; logPath?: string; targetLanguage: string; digest?: string }

export interface TranslationRunnerRequest {
  prompt: string; text?: string; setup?: string; sessionId?: string
  model: string; effort?: string; maxTokens: number; timeoutMs: number; signal?: AbortSignal
}

export interface TranslationRunnerResult {
  ok: boolean; text: string; error?: string; code?: string; accountId?: string; durationMs?: number
}

export interface TranslationServiceDeps {
  cfg: () => PluginConfig
  catalog: () => Catalog
  run: (req: TranslationRunnerRequest) => Promise<TranslationRunnerResult>
  getSession: (id: string) => TranslationSessionLike | undefined
  appendRecord?: (sessionId: string, record: TranslationRecord) => number | null | Promise<number | null>
  autoEnabled?: (sessionId: string) => boolean
  sessionCwd?: (sessionId: string) => string | undefined
  sessionLogPath?: (sessionId: string) => string | undefined
  poolQuotaHops?: () => number
  log?: (msg: string) => void
  now?: () => number
  schedule?: (fn: () => Promise<unknown>, ms: number) => void
}

export interface TranslateTurnOptions {
  model?: string; effort?: string; targetLanguage?: string; force?: boolean; full?: boolean; persist?: boolean
}

export interface PendingTranslation { turn: number; startedAt: number }
export interface TurnAnswer { text: string; anchorSeq: number; messageId?: string; sourceModel?: string }
