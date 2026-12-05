import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { defaultConfig, type AgyTransportMode, type PermissionMode, type PluginConfig, type TranslateDisplayMode, type WarmupWindowMode } from './types.ts'
import { MIN_WARMUP_INTERVAL_HOURS } from './timeouts.ts'
import { normalizeCommandLocale } from './command-locales.ts'
import { readJsonCached } from './fast-io.ts'
import { parsePrintTimeoutMinutes } from './timeout-parse.ts'

export { parsePrintTimeoutMinutes } from './timeout-parse.ts'
export interface OverridesFile { [key: string]: unknown }

export function clampWarmupIntervalHours(hours: number): number {
  const floored = Math.floor(hours)
  return !Number.isFinite(floored) || floored <= 0 ? 0 : Math.min(168, Math.max(MIN_WARMUP_INTERVAL_HOURS, floored))
}

export const dshHome = (): string => process.env.DSH_HOME ?? join(homedir(), '.dsh')
export const stateDir = (): string => join(dshHome(), 'agy-link')
export const overridesPath = (): string => join(stateDir(), 'runtime-overrides.json')

export function readOverrides(file = overridesPath()): OverridesFile {
  const v = readJsonCached<unknown>(file, null)
  return v && typeof v === 'object' ? { ...(v as OverridesFile) } : {}
}

export function macFileAuthOnly(env: NodeJS.ProcessEnv = process.env, overrides?: OverridesFile): boolean {
  if (process.platform !== 'darwin') return false
  if (env.DSH_AGY_MAC_FILE_AUTH_ONLY !== undefined) {
    const fromEnv = asBool(env.DSH_AGY_MAC_FILE_AUTH_ONLY)
    if (fromEnv !== undefined) return fromEnv
  }
  if (overrides !== undefined) return asBool(overrides.macFileAuthOnly) === true
  if (env.NODE_TEST_CONTEXT !== undefined && !env.DSH_HOME) return false
  return asBool(readOverrides().macFileAuthOnly) === true
}

const asString = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const asMcpConfigScope = (v: unknown): PluginConfig['mcpConfigScope'] | undefined =>
  v === 'global' || v === 'workspace' || v === 'both' || v === 'acp' ? v : undefined

function asBool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase()
    if (s === 'true' || s === '1' || s === 'yes' || s === 'on') return true
    if (s === 'false' || s === '0' || s === 'no' || s === 'off') return false
  }
  return undefined
}

function asNum(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v)
  return undefined
}

function asStringArray(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out: string[] = [], seen = new Set<string>()
  for (const x of v) {
    if (typeof x !== 'string') continue
    const s = x.trim()
    if (s !== '' && !seen.has(s)) { seen.add(s); out.push(s) }
  }
  return out
}

const MODES: readonly PermissionMode[] = ['skip', 'auto', 'plan', 'accept-edits']
const asMode = (v: unknown): PermissionMode | undefined => (typeof v === 'string' && (MODES as readonly string[]).includes(v) ? (v as PermissionMode) : undefined)
const asEnum = <T extends string>(v: unknown, allowed: readonly T[]): T | undefined => {
  if (typeof v !== 'string') return undefined
  const s = v.trim().toLowerCase()
  return (allowed as readonly string[]).includes(s) ? (s as T) : undefined
}
const asTransport = (v: unknown): AgyTransportMode | undefined => asEnum(v, ['cli', 'acp'])
const asTranslateDisplay = (v: unknown): TranslateDisplayMode | undefined => asEnum(v, ['card', 'replace'])
const asWarmupWindows = (v: unknown): WarmupWindowMode | undefined => asEnum(v, ['weekly', '5h', 'both'])

const BOOL_KEYS: readonly (keyof PluginConfig)[] = [
  'enabled', 'sandbox', 'imageTool', 'syncAccountCustomizations', 'agyReaper', 'parallelSameAccount',
  'respectExternalSignIn', 'macFileAuthOnly', 'reapOrphanMcp', 'reapStrayAcp', 'forwardSystemPrompt',
  'auxNeutralWorkspace', 'cloakSystemPrompt', 'allowAuxiliary', 'askTool', 'mcpBridge', 'mcpSchemaDoctor',
  'mcpUseHostToolPolicy', 'autoFallbackModel', 'disableTelemetry', 'quotaViaCli', 'suppressAgyAutoUpdate',
  'autoWarmup', 'autoTranslate', 'translateSkipSameModel', 'translateBindConversation', 'showHeaderBadge',
  'showTranslateAction', 'showOrchestration', 'nativeSubagents', 'poolWideCatalog', 'btwEnabled', 'btwInline',
  'slashCommandsEnabled', 'tslEnabled', 'backgroundWakeup', 'builtInMediaPreviewOnly',
]

const STR_KEYS: readonly (keyof PluginConfig)[] = [
  'agyBin', 'agent', 'agySettings', 'defaultModel', 'defaultEffort', 'orchestratorPlannerModel',
  'orchestratorPlannerEffort', 'orchestratorExecutorModel', 'orchestratorExecutorEffort', 'printTimeout',
  'workspaceRoot', 'mediaDir', 'mcpConfigPath', 'mcpToolAllowlist', 'proxyUrl', 'cloudCodeUrl',
  'warmupDailyTime', 'warmupTimezone', 'translateModel', 'translateEffort', 'translateTargetLanguage',
  'imageModel', 'imageEffort', 'imageOutputDir', 'btwModel', 'btwEffort',
]

const NUM_KEYS: readonly (keyof PluginConfig)[] = [
  'mediaMaxFileBytes', 'timeoutMs', 'longToolIdleMinutes', 'maxTurnMinutes', 'idleGraceMinutes',
  'printTimeoutMs', 'agyIdleKillMs', 'dispatchTimeoutMinutes', 'dispatchRetries', 'maxConcurrent',
  'contextWindowDefault', 'maxTokensDefault', 'digestMaxChars', 'contextTransferMaxChars',
  'contextTransferMaxBytes', 'contextTransferFileAboveBytes', 'promptMaxBytes', 'contextTransferFileMaxBytes',
  'modelsCacheTtlMs', 'compactionMaxChars', 'mediaTtlMs', 'mediaMaxBytes', 'mediaMaxImages',
  'rateLimitPerMinute', 'logRetentionDays', 'quotaPollIntervalMs', 'poolResetWaitMs', 'warmupIntervalHours',
  'warmupMaxProbesPerRun', 'translateMaxChars', 'translateMaxTokens', 'translateTimeoutMs', 'translateRetries',
  'translateMinIntervalMs', 'imageTimeoutMs', 'imageMaxBytes', 'imageRetries', 'backgroundWakeupTtlMinutes',
  'backgroundWakeupMaxPerSession', 'scheduleReleaseSeconds',
]

const ARR_KEYS: readonly (keyof PluginConfig)[] = ['addDirs', 'hiddenModels', 'selectedModels', 'warmupModels']

const ENV_BOOL: readonly (readonly [keyof PluginConfig, string])[] = [
  ['enabled', 'DSH_AGY_ENABLED'], ['sandbox', 'DSH_AGY_SANDBOX'], ['imageTool', 'DSH_AGY_IMAGE_TOOL'],
  ['syncAccountCustomizations', 'DSH_AGY_SYNC_CUSTOMIZATIONS'], ['agyReaper', 'DSH_AGY_REAPER'],
  ['mcpBridge', 'DSH_AGY_MCP_BRIDGE'], ['mcpSchemaDoctor', 'DSH_AGY_MCP_SCHEMA_DOCTOR'],
  ['autoFallbackModel', 'DSH_AGY_AUTO_FALLBACK_MODEL'], ['disableTelemetry', 'DSH_AGY_DISABLE_TELEMETRY'],
  ['quotaViaCli', 'DSH_AGY_QUOTA_VIA_CLI'], ['suppressAgyAutoUpdate', 'DSH_AGY_SUPPRESS_AUTOUPDATE'],
  ['autoWarmup', 'DSH_AGY_AUTO_WARMUP'], ['autoTranslate', 'DSH_AGY_AUTO_TRANSLATE'],
  ['showHeaderBadge', 'DSH_AGY_SHOW_HEADER_BADGE'], ['showTranslateAction', 'DSH_AGY_SHOW_TRANSLATE_ACTION'],
  ['showOrchestration', 'DSH_AGY_SHOW_ORCHESTRATION'], ['nativeSubagents', 'DSH_AGY_NATIVE_SUBAGENTS'],
  ['poolWideCatalog', 'DSH_AGY_POOL_WIDE_CATALOG'], ['btwEnabled', 'DSH_AGY_BTW_ENABLED'],
  ['btwInline', 'DSH_AGY_BTW_INLINE'], ['slashCommandsEnabled', 'DSH_AGY_SLASH_COMMANDS_ENABLED'],
  ['tslEnabled', 'DSH_AGY_TSL_ENABLED'], ['cloakSystemPrompt', 'DSH_AGY_CLOAK_SYSTEM_PROMPT'],
  ['auxNeutralWorkspace', 'DSH_AGY_AUX_NEUTRAL_WORKSPACE'], ['reapOrphanMcp', 'DSH_AGY_REAP_ORPHAN_MCP'],
  ['reapStrayAcp', 'DSH_AGY_REAP_STRAY_ACP'], ['backgroundWakeup', 'DSH_AGY_BACKGROUND_WAKEUP'],
  ['builtInMediaPreviewOnly', 'DSH_AGY_BUILTIN_MEDIA_ONLY'], ['macFileAuthOnly', 'DSH_AGY_MAC_FILE_AUTH_ONLY'],
  ['respectExternalSignIn', 'DSH_AGY_RESPECT_EXTERNAL_SIGN_IN'],
]

const ENV_STR_NONEMPTY: readonly (readonly [keyof PluginConfig, string])[] = [
  ['agyBin', 'DSH_AGY_BIN'], ['defaultModel', 'DSH_AGY_DEFAULT_MODEL'], ['defaultEffort', 'DSH_AGY_DEFAULT_EFFORT'],
  ['workspaceRoot', 'DSH_AGY_WORKSPACE_ROOT'], ['mediaDir', 'DSH_AGY_MEDIA_DIR'],
  ['mcpToolAllowlist', 'DSH_AGY_MCP_TOOL_ALLOWLIST'], ['mcpConfigPath', 'DSH_AGY_MCP_CONFIG_PATH'],
  ['proxyUrl', 'DSH_AGY_PROXY_URL'], ['translateModel', 'DSH_AGY_TRANSLATE_MODEL'],
  ['translateEffort', 'DSH_AGY_TRANSLATE_EFFORT'], ['translateTargetLanguage', 'DSH_AGY_TRANSLATE_LANG'],
  ['imageModel', 'DSH_AGY_IMAGE_MODEL'], ['imageEffort', 'DSH_AGY_IMAGE_EFFORT'], ['imageOutputDir', 'DSH_AGY_IMAGE_OUTPUT_DIR'],
]

const ENV_STR_ANY: readonly (readonly [keyof PluginConfig, string])[] = [
  ['agent', 'DSH_AGY_AGENT'], ['agySettings', 'DSH_AGY_SETTINGS'],
  ['orchestratorPlannerModel', 'DSH_AGY_ORCHESTRATOR_PLANNER_MODEL'],
  ['orchestratorPlannerEffort', 'DSH_AGY_ORCHESTRATOR_PLANNER_EFFORT'],
  ['orchestratorExecutorModel', 'DSH_AGY_ORCHESTRATOR_EXECUTOR_MODEL'],
  ['orchestratorExecutorEffort', 'DSH_AGY_ORCHESTRATOR_EXECUTOR_EFFORT'],
  ['warmupDailyTime', 'DSH_AGY_WARMUP_DAILY_TIME'], ['warmupTimezone', 'DSH_AGY_WARMUP_TIMEZONE'],
  ['btwModel', 'DSH_AGY_BTW_MODEL'], ['btwEffort', 'DSH_AGY_BTW_EFFORT'],
]

type NumMode = 'pos' | 'nonneg' | 'posFloor' | 'nonnegFloor' | 'any' | 'anyFloor' | 'min60k'
const ENV_NUM: readonly (readonly [keyof PluginConfig, string, NumMode])[] = [
  ['mediaMaxFileBytes', 'DSH_AGY_MEDIA_MAX_FILE_BYTES', 'pos'], ['timeoutMs', 'DSH_AGY_TIMEOUT_MS', 'pos'],
  ['longToolIdleMinutes', 'DSH_AGY_LONG_TOOL_IDLE_MINUTES', 'nonneg'], ['maxTurnMinutes', 'DSH_AGY_MAX_TURN_MINUTES', 'nonneg'],
  ['idleGraceMinutes', 'DSH_AGY_IDLE_GRACE_MINUTES', 'nonneg'], ['printTimeoutMs', 'DSH_AGY_PRINT_TIMEOUT_MS', 'pos'],
  ['agyIdleKillMs', 'DSH_AGY_IDLE_KILL_MS', 'nonneg'], ['contextWindowDefault', 'DSH_AGY_CONTEXT_WINDOW', 'posFloor'],
  ['promptMaxBytes', 'DSH_AGY_PROMPT_MAX_BYTES', 'anyFloor'], ['maxTokensDefault', 'DSH_AGY_MAX_TOKENS', 'posFloor'],
  ['mediaTtlMs', 'DSH_AGY_MEDIA_TTL_MS', 'pos'], ['mcpAlwaysLoadMaxBytes', 'DSH_AGY_MCP_ALWAYS_LOAD_MAX_BYTES', 'nonnegFloor'],
  ['rateLimitPerMinute', 'DSH_AGY_RATE_LIMIT_PER_MINUTE', 'nonneg'], ['logRetentionDays', 'DSH_AGY_LOG_RETENTION_DAYS', 'pos'],
  ['quotaPollIntervalMs', 'DSH_AGY_QUOTA_POLL_INTERVAL_MS', 'min60k'],
  ['warmupMaxProbesPerRun', 'DSH_AGY_WARMUP_MAX_PROBES', 'nonnegFloor'],
  ['imageTimeoutMs', 'DSH_AGY_IMAGE_TIMEOUT_MS', 'any'], ['imageMaxBytes', 'DSH_AGY_IMAGE_MAX_BYTES', 'any'],
  ['imageRetries', 'DSH_AGY_IMAGE_RETRIES', 'any'], ['scheduleReleaseSeconds', 'DSH_AGY_SCHEDULE_RELEASE_SECONDS', 'nonnegFloor'],
]

export function resolveConfig(entry: Record<string, unknown> | undefined, env: NodeJS.ProcessEnv = process.env, overrides: OverridesFile = readOverrides()): PluginConfig {
  const base = defaultConfig(), e = entry ?? {}, layers: Record<string, unknown>[] = [overrides, e]
  const get = (k: string): unknown => {
    if (Object.prototype.hasOwnProperty.call(overrides, k) && overrides[k] !== undefined && overrides[k] !== null) return overrides[k]
    for (const l of layers) if (l[k] !== undefined && l[k] !== null && l[k] !== '') return l[k]
    return undefined
  }
  const cfg: PluginConfig = { ...base }, rawCfg = cfg as unknown as Record<string, unknown>
  for (const k of BOOL_KEYS) { const v = asBool(get(k)); if (v !== undefined) rawCfg[k] = v }
  for (const k of STR_KEYS) { const v = asString(get(k)); if (v !== undefined) rawCfg[k] = v }
  for (const k of NUM_KEYS) { const v = asNum(get(k)); if (v !== undefined) rawCfg[k] = v }
  for (const k of ARR_KEYS) { const v = asStringArray(get(k)); if (v !== undefined) rawCfg[k] = v }
  const extra = get('extraArgs')
  if (Array.isArray(extra)) cfg.extraArgs = extra.filter((x): x is string => typeof x === 'string')
  const fb = get('fallbackModels')
  if (Array.isArray(fb)) cfg.fallbackModels = fb.filter((x): x is PluginConfig['fallbackModels'][number] => Boolean(x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string'))
  cfg.permissionMode = asMode(get('permissionMode')) ?? base.permissionMode
  cfg.transport = asTransport(get('transport')) ?? base.transport
  cfg.mcpBridgeScope = ([env.DSH_AGY_MCP_BRIDGE_SCOPE, overrides.mcpBridgeScope, e.mcpBridgeScope].find((v) => v === 'all' || v === 'host-only') as PluginConfig['mcpBridgeScope']) ?? base.mcpBridgeScope
  cfg.mcpConfigScope = asMcpConfigScope(get('mcpConfigScope')) ?? base.mcpConfigScope
  const cap = asNum(get('mcpAlwaysLoadMaxBytes'))
  if (cap !== undefined && cap >= 0) cfg.mcpAlwaysLoadMaxBytes = Math.floor(cap)
  cfg.warmupWindows = asWarmupWindows(get('warmupWindows')) ?? base.warmupWindows
  cfg.translateDisplay = asTranslateDisplay(get('translateDisplay')) ?? base.translateDisplay
  cfg.commandLocale = normalizeCommandLocale(get('commandLocale')) ?? base.commandLocale

  for (const [k, ek] of ENV_BOOL) { if (env[ek] !== undefined) { const v = asBool(env[ek]); if (v !== undefined) rawCfg[k] = v } }
  for (const [k, ek] of ENV_STR_NONEMPTY) { if (env[ek]) rawCfg[k] = env[ek] }
  for (const [k, ek] of ENV_STR_ANY) { if (env[ek] !== undefined) rawCfg[k] = env[ek] }
  if (env.DSH_AGY_CLOUD_CODE_URL !== undefined) cfg.cloudCodeUrl = env.DSH_AGY_CLOUD_CODE_URL.trim()
  if (env.DSH_AGY_PRINT_TIMEOUT !== undefined && env.DSH_AGY_PRINT_TIMEOUT !== '') {
    cfg.printTimeout = env.DSH_AGY_PRINT_TIMEOUT
    cfg.printTimeoutMs = parsePrintTimeoutMinutes(env.DSH_AGY_PRINT_TIMEOUT, cfg.printTimeoutMs, 60) * 60_000
  }
  for (const [k, ek, mode] of ENV_NUM) {
    const raw = env[ek]
    if (raw === undefined || (mode !== 'nonnegFloor' && raw === '')) continue
    const v = asNum(raw)
    if (v === undefined) continue
    if (mode === 'pos' && v > 0) rawCfg[k] = v
    else if (mode === 'nonneg' && v >= 0) rawCfg[k] = v
    else if (mode === 'posFloor' && v > 0) rawCfg[k] = Math.floor(v)
    else if (mode === 'nonnegFloor' && v >= 0) rawCfg[k] = Math.floor(v)
    else if (mode === 'any') rawCfg[k] = v
    else if (mode === 'anyFloor' && Number.isFinite(v)) rawCfg[k] = Math.floor(v)
    else if (mode === 'min60k' && v >= 60_000) rawCfg[k] = v
  }
  if (env.DSH_AGY_MODE) { const m = asMode(env.DSH_AGY_MODE); if (m) cfg.permissionMode = m }
  if (env.DSH_AGY_SKIP_PERMISSIONS !== undefined) { const skip = asBool(env.DSH_AGY_SKIP_PERMISSIONS); if (skip !== undefined) cfg.permissionMode = skip ? 'skip' : 'plan' }
  if (env.DSH_AGY_TRANSPORT) { const t = asTransport(env.DSH_AGY_TRANSPORT); if (t) cfg.transport = t }
  if (env.DSH_AGY_EXTRA_ARGS) cfg.extraArgs = env.DSH_AGY_EXTRA_ARGS.split(/\s+/).filter(Boolean)
  if (env.DSH_AGY_HIDDEN_MODELS) { const list = asStringArray(env.DSH_AGY_HIDDEN_MODELS.split(',')); if (list) cfg.hiddenModels = list }
  if (env.DSH_AGY_SELECTED_MODELS) { const list = asStringArray(env.DSH_AGY_SELECTED_MODELS.split(',')); if (list && list.length > 0) cfg.selectedModels = list }
  if (env.DSH_AGY_ADD_DIRS !== undefined) { const list = asStringArray(env.DSH_AGY_ADD_DIRS.split(delimiter === ';' ? /[;,\n]/ : /[:,\n]/)); if (list) cfg.addDirs = list }
  if (env.DSH_AGY_MCP_CONFIG_SCOPE !== undefined) { const s = asMcpConfigScope(env.DSH_AGY_MCP_CONFIG_SCOPE); if (s !== undefined) cfg.mcpConfigScope = s }
  if (env.DSH_AGY_WARMUP_MODELS) { const wm = asStringArray(env.DSH_AGY_WARMUP_MODELS.split(',')); if (wm) cfg.warmupModels = wm }
  if (env.DSH_AGY_WARMUP_WINDOWS) { const ww = asWarmupWindows(env.DSH_AGY_WARMUP_WINDOWS); if (ww) cfg.warmupWindows = ww }
  if (env.DSH_AGY_WARMUP_INTERVAL_HOURS) { const ih = asNum(env.DSH_AGY_WARMUP_INTERVAL_HOURS); if (ih !== undefined && ih >= 0) cfg.warmupIntervalHours = Math.min(168, Math.floor(ih)) }
  const td = asTranslateDisplay(env.DSH_AGY_TRANSLATE_DISPLAY)
  if (td !== undefined) cfg.translateDisplay = td
  if (env.DSH_AGY_COMMAND_LOCALE !== undefined) { const cl = normalizeCommandLocale(env.DSH_AGY_COMMAND_LOCALE); if (cl) cfg.commandLocale = cl }
  if (env.DSH_AGY_BACKGROUND_WAKEUP_TTL_MINUTES) { const ttl = asNum(env.DSH_AGY_BACKGROUND_WAKEUP_TTL_MINUTES); if (ttl !== undefined && ttl > 0) cfg.backgroundWakeupTtlMinutes = Math.min(240, Math.max(1, Math.floor(ttl))) }
  if (env.DSH_AGY_BACKGROUND_WAKEUP_MAX_PER_SESSION) { const m = asNum(env.DSH_AGY_BACKGROUND_WAKEUP_MAX_PER_SESSION); if (m !== undefined && m > 0) cfg.backgroundWakeupMaxPerSession = Math.min(100, Math.max(1, Math.floor(m))) }
  cfg.warmupIntervalHours = clampWarmupIntervalHours(cfg.warmupIntervalHours)
  cfg.warmupMaxProbesPerRun = Math.min(200, Math.max(0, Math.floor(cfg.warmupMaxProbesPerRun)))
  cfg.backgroundWakeupTtlMinutes = Math.min(240, Math.max(1, Math.floor(cfg.backgroundWakeupTtlMinutes)))
  cfg.backgroundWakeupMaxPerSession = Math.min(100, Math.max(1, Math.floor(cfg.backgroundWakeupMaxPerSession)))
  cfg.scheduleReleaseSeconds = Math.min(600, Math.max(0, Math.floor(cfg.scheduleReleaseSeconds)))
  return cfg
}
