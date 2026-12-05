import { DEFAULT_FALLBACK_MODELS, PREFERRED_CLAUDE, PREFERRED_GEMINI_HYDROGEN, type FallbackModelDef } from '../model-lineup.ts'
import type { CommandLocaleSetting } from '../command-locales.ts'

export const PROVIDER_ID = 'antigravity'
export const PLUGIN_ID = 'agy-link'
export const PKG_NAME = 'dsh-agy-link'

export type PermissionMode = 'skip' | 'auto' | 'plan' | 'accept-edits'
export type AgyTransportMode = 'cli' | 'acp'
export type WarmupWindowMode = 'weekly' | '5h' | 'both'
export type TranslateDisplayMode = 'card' | 'replace'

export interface PluginConfig {
  enabled: boolean; agyBin: string; extraArgs: readonly string[]; permissionMode: PermissionMode
  sandbox: boolean; agent: string; agySettings: string; transport: AgyTransportMode
  imageTool: boolean; syncAccountCustomizations: boolean; mediaMaxFileBytes: number
  defaultModel: string; defaultEffort: string
  orchestratorPlannerModel: string; orchestratorPlannerEffort: string
  orchestratorExecutorModel: string; orchestratorExecutorEffort: string
  timeoutMs: number; longToolIdleMinutes: number; maxTurnMinutes: number; idleGraceMinutes: number
  printTimeout: string; printTimeoutMs: number; agyIdleKillMs: number; agyReaper: boolean
  dispatchTimeoutMinutes: number; dispatchRetries: number; parallelSameAccount: boolean
  reapOrphanMcp: boolean; reapStrayAcp: boolean; respectExternalSignIn: boolean; macFileAuthOnly: boolean
  maxConcurrent: number; contextWindowDefault: number; maxTokensDefault: number
  forwardSystemPrompt: boolean; auxNeutralWorkspace: boolean; cloakSystemPrompt: boolean
  digestMaxChars: number; contextTransferMaxChars: number; contextTransferMaxBytes: number
  contextTransferFileAboveBytes: number; promptMaxBytes: number; contextTransferFileMaxBytes: number
  modelsCacheTtlMs: number; allowAuxiliary: boolean; compactionMaxChars: number
  workspaceRoot: string; addDirs: readonly string[]; fallbackModels: readonly FallbackModelDef[]
  hiddenModels: readonly string[]; selectedModels: readonly string[]; askTool: boolean
  mediaDir: string; mediaTtlMs: number; mediaMaxBytes: number; mediaMaxImages: number
  mcpBridge: boolean; mcpSchemaDoctor: boolean; mcpBridgeScope: 'all' | 'host-only'
  mcpConfigScope: 'global' | 'workspace' | 'both' | 'acp'; mcpConfigPath: string
  mcpToolAllowlist: string; mcpUseHostToolPolicy: boolean; mcpAlwaysLoadMaxBytes: number
  rateLimitPerMinute: number; autoFallbackModel: boolean; logRetentionDays: number; disableTelemetry: boolean
  quotaPollIntervalMs: number; poolResetWaitMs: number; quotaViaCli: boolean
  proxyUrl: string; cloudCodeUrl: string; suppressAgyAutoUpdate: boolean
  autoWarmup: boolean; warmupModels: readonly string[]; warmupWindows: WarmupWindowMode
  warmupDailyTime: string; warmupTimezone: string; warmupIntervalHours: number; warmupMaxProbesPerRun: number
  autoTranslate: boolean; translateDisplay: TranslateDisplayMode; translateModel: string
  translateEffort: string; translateTargetLanguage: string; translateMaxChars: number
  translateMaxTokens: number; translateTimeoutMs: number; translateRetries: number
  translateBindConversation: boolean; translateSkipSameModel: boolean; translateMinIntervalMs: number
  showHeaderBadge: boolean; showTranslateAction: boolean; showOrchestration: boolean
  nativeSubagents: boolean; poolWideCatalog: boolean
  imageModel: string; imageEffort: string; imageTimeoutMs: number; imageMaxBytes: number
  imageOutputDir: string; imageRetries: number
  btwEnabled: boolean; btwInline: boolean; btwModel: string; btwEffort: string
  slashCommandsEnabled: boolean; tslEnabled: boolean; commandLocale: CommandLocaleSetting
  backgroundWakeup: boolean; backgroundWakeupTtlMinutes: number; backgroundWakeupMaxPerSession: number
  scheduleReleaseSeconds: number; builtInMediaPreviewOnly: boolean
}

export { DEFAULT_FALLBACK_MODELS }
export type { FallbackModelDef }

export function defaultConfig(): PluginConfig {
  return {
    enabled: true, agyBin: '', extraArgs: [], permissionMode: 'skip', sandbox: false, agent: '', agySettings: '',
    transport: 'acp', imageTool: true, syncAccountCustomizations: true, mediaMaxFileBytes: 20 * 1024 * 1024,
    defaultModel: '', defaultEffort: 'high',
    orchestratorPlannerModel: '', orchestratorPlannerEffort: '', orchestratorExecutorModel: '', orchestratorExecutorEffort: '',
    timeoutMs: 600_000, longToolIdleMinutes: 240, maxTurnMinutes: 0, idleGraceMinutes: 10,
    printTimeout: '4h', printTimeoutMs: 14_400_000, agyIdleKillMs: 1_200_000, agyReaper: true,
    dispatchTimeoutMinutes: 15, dispatchRetries: 1, parallelSameAccount: true,
    reapOrphanMcp: true, reapStrayAcp: true, respectExternalSignIn: true, macFileAuthOnly: false,
    maxConcurrent: 0, contextWindowDefault: 1_048_576, maxTokensDefault: 65_536,
    forwardSystemPrompt: false, auxNeutralWorkspace: true, cloakSystemPrompt: true,
    digestMaxChars: 8_000, contextTransferMaxChars: 660_000, contextTransferMaxBytes: 150_000,
    contextTransferFileAboveBytes: 150_000, promptMaxBytes: 150_000, contextTransferFileMaxBytes: 2_000_000,
    modelsCacheTtlMs: 300_000, allowAuxiliary: true, compactionMaxChars: 800_000,
    workspaceRoot: '', addDirs: [], fallbackModels: DEFAULT_FALLBACK_MODELS, hiddenModels: [], selectedModels: [],
    askTool: false, mediaDir: '', mediaTtlMs: 86_400_000, mediaMaxBytes: 10 * 1024 * 1024, mediaMaxImages: 8,
    mcpBridge: false, mcpSchemaDoctor: true, mcpBridgeScope: 'all', mcpConfigScope: 'global',
    mcpConfigPath: '', mcpToolAllowlist: '', mcpUseHostToolPolicy: false, mcpAlwaysLoadMaxBytes: 0,
    rateLimitPerMinute: 0, autoFallbackModel: false, logRetentionDays: 7, disableTelemetry: true,
    quotaPollIntervalMs: 60 * 60_000, poolResetWaitMs: 15 * 60_000, quotaViaCli: true,
    proxyUrl: '', cloudCodeUrl: '', suppressAgyAutoUpdate: process.platform === 'win32',
    autoWarmup: false, warmupModels: [PREFERRED_GEMINI_HYDROGEN, PREFERRED_CLAUDE], warmupWindows: 'weekly',
    warmupDailyTime: '', warmupTimezone: '', warmupIntervalHours: 0, warmupMaxProbesPerRun: 12,
    autoTranslate: false, translateDisplay: 'card', translateModel: PREFERRED_GEMINI_HYDROGEN, translateEffort: 'low',
    translateTargetLanguage: '中文（简体）', translateMaxChars: 8_000, translateMaxTokens: 4_096,
    translateTimeoutMs: 120_000, translateRetries: 2, translateBindConversation: true, translateSkipSameModel: true,
    translateMinIntervalMs: 3_000, showHeaderBadge: true, showTranslateAction: true, showOrchestration: true,
    nativeSubagents: true, poolWideCatalog: false,
    imageModel: '', imageEffort: 'medium', imageTimeoutMs: 240_000, imageMaxBytes: 20 * 1024 * 1024,
    imageOutputDir: '', imageRetries: 1, btwEnabled: true, btwInline: false, btwModel: '', btwEffort: 'medium',
    slashCommandsEnabled: true, tslEnabled: true, commandLocale: 'auto',
    backgroundWakeup: false, backgroundWakeupTtlMinutes: 30, backgroundWakeupMaxPerSession: 12,
    scheduleReleaseSeconds: 10, builtInMediaPreviewOnly: false,
  }
}
