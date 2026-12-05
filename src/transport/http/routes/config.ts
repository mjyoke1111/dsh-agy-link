import { isEffortId } from '../../../common/reasoning.ts'
import { MIN_WARMUP_INTERVAL_HOURS } from '../../../common/timeouts.ts'
import type { HostServices } from '../../../host/services.ts'
import { postJson, sendJson, strField, type RouteRegistrar } from '../respond.ts'

const BOOLEAN_KEYS = new Set([
  'enabled', 'sandbox', 'askTool', 'imageTool', 'syncAccountCustomizations', 'backgroundWakeup',
  'mcpBridge', 'mcpSchemaDoctor', 'btwEnabled', 'btwInline', 'slashCommandsEnabled', 'tslEnabled', 'cloakSystemPrompt',
  'respectExternalSignIn', 'macFileAuthOnly', 'auxNeutralWorkspace', 'builtInMediaPreviewOnly',
  'autoWarmup', 'autoTranslate', 'translateSkipSameModel', 'translateBindConversation',
  'showHeaderBadge', 'showTranslateAction', 'showOrchestration', 'nativeSubagents', 'poolWideCatalog',
  'reapStrayAcp', 'agyReaper', 'mcpUseHostToolPolicy',
])
const STRING_KEYS = new Set([
  'agent', 'defaultModel', 'workspaceRoot', 'warmupTimezone',
  'orchestratorPlannerModel', 'orchestratorExecutorModel',
  'translateModel', 'translateTargetLanguage',
  'imageModel', 'imageOutputDir', 'btwModel', 'printTimeout', 'cloudCodeUrl',
])
const EFFORT_KEYS = new Set([
  'defaultEffort', 'orchestratorPlannerEffort', 'orchestratorExecutorEffort',
  'translateEffort', 'imageEffort', 'btwEffort',
])
const STRING_ARRAY_LABELS: Record<string, string> = {
  hiddenModels: 'model ids', selectedModels: 'model ids', warmupModels: 'model names', addDirs: 'directory paths',
}
const INT_BOUNDS: Record<string, [number, number, string]> = {
  mcpAlwaysLoadMaxBytes: [0, 100_000, 'mcpAlwaysLoadMaxBytes must be an integer between 0 and 100000 (0 = disabled)'],
  promptMaxBytes: [16_000, 192_000, 'promptMaxBytes must be a whole number of bytes between 16000 and 192000'],
  scheduleReleaseSeconds: [0, 600, 'scheduleReleaseSeconds must be a whole number of seconds between 0 and 600 (0 = keep the turn open)'],
  translateMaxChars: [256, 200_000, 'translateMaxChars must be an integer between 256 and 200000'],
  translateMinIntervalMs: [0, 300_000, 'translateMinIntervalMs must be an integer between 0 and 300000'],
  imageTimeoutMs: [5_000, 600_000, 'imageTimeoutMs must be an integer between 5000 and 600000'],
  imageMaxBytes: [1024, 100 * 1024 * 1024, 'imageMaxBytes must be an integer between 1024 and 104857600'],
  imageRetries: [0, 5, 'imageRetries must be an integer between 0 and 5'],
  printTimeoutMs: [60_000, 24 * 3_600_000, 'printTimeoutMs must be an integer between 60000 and 86400000'],
  agyIdleKillMs: [0, 24 * 3_600_000, 'agyIdleKillMs must be an integer between 0 and 86400000 (0 disables the idle reap)'],
}
const ENUM_CHECKS: Record<string, [Set<string>, string]> = {
  permissionMode: [new Set(['skip', 'auto', 'plan', 'accept-edits']), 'permissionMode must be skip, auto, plan, or accept-edits'],
  mcpBridgeScope: [new Set(['all', 'host-only']), 'mcpBridgeScope must be all or host-only'],
  mcpConfigScope: [new Set(['global', 'workspace', 'both', 'acp']), 'mcpConfigScope must be global, workspace, both, or acp'],
  transport: [new Set(['cli', 'acp']), 'transport must be cli or acp'],
  translateDisplay: [new Set(['card', 'replace']), 'translateDisplay must be card or replace'],
  commandLocale: [new Set(['auto', 'en', 'zh', 'es', 'pt-BR', 'ja', 'ko', 'fr', 'de', 'ru', 'hi', 'bn', 'ar']), 'commandLocale must be auto or a supported locale (en, zh, es, pt-BR, ja, ko, fr, de, ru, hi, bn, ar)'],
  warmupWindows: [new Set(['weekly', '5h', 'both']), 'warmupWindows must be weekly, 5h, or both'],
}
const ALLOWED_KEYS = new Set([
  ...BOOLEAN_KEYS, ...STRING_KEYS, ...EFFORT_KEYS,
  ...Object.keys(STRING_ARRAY_LABELS), ...Object.keys(INT_BOUNDS), ...Object.keys(ENUM_CHECKS),
  'warmupDailyTime', 'warmupIntervalHours', 'warmupMaxProbesPerRun', 'quotaPollIntervalMs', 'agySettings',
])
const PICKER_KEYS = new Set(['hiddenModels', 'selectedModels', 'poolWideCatalog', 'showOrchestration', 'enabled'])

export function validateConfigValue(key: string, value: unknown): string | null {
  if (key in STRING_ARRAY_LABELS) {
    if (!Array.isArray(value) || !value.every((x) => typeof x === 'string')) return `${key} must be an array of ${STRING_ARRAY_LABELS[key]}`
    return key === 'addDirs' && value.some((x) => /[\r\n\0]/.test(x)) ? 'addDirs entries must not contain control characters' : null
  }
  if (BOOLEAN_KEYS.has(key)) return typeof value === 'boolean' ? null : `${key} must be a boolean`
  if (STRING_KEYS.has(key)) {
    if (typeof value !== 'string') return `${key} must be a string`
    return /[\r\n\0]/.test(value) ? `${key} must not contain control characters` : null
  }
  if (EFFORT_KEYS.has(key)) {
    if (typeof value !== 'string') return `${key} must be a string`
    const trimmed = value.trim().toLowerCase()
    return trimmed !== '' && !isEffortId(trimmed) ? `${key} must be empty or a valid reasoning effort` : null
  }
  if (key in INT_BOUNDS) {
    const [min, max, msg] = INT_BOUNDS[key]!
    return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? null : msg
  }
  if (key in ENUM_CHECKS) {
    const [set, msg] = ENUM_CHECKS[key]!
    return typeof value === 'string' && set.has(value) ? null : msg
  }
  if (key === 'warmupDailyTime') return typeof value === 'string' && (value === '' || /^\d{1,2}:\d{2}$/.test(value.trim())) ? null : 'warmupDailyTime must be HH:MM or empty'
  if (key === 'warmupIntervalHours') {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 168) return 'warmupIntervalHours must be a number between 0 and 168'
    return value > 0 && value < MIN_WARMUP_INTERVAL_HOURS ? `warmupIntervalHours must be 0 (off) or at least ${MIN_WARMUP_INTERVAL_HOURS}` : null
  }
  if (key === 'warmupMaxProbesPerRun') return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 200 ? null : 'warmupMaxProbesPerRun must be a number between 0 and 200 (0 = unlimited)'
  if (key === 'quotaPollIntervalMs') return typeof value === 'number' && Number.isFinite(value) && value >= 60_000 ? null : 'quotaPollIntervalMs must be a number of milliseconds >= 60000'
  if (key === 'agySettings') {
    if (typeof value !== 'string') return 'agySettings must be a string'
    const trimmed = value.trim()
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'agySettings JSON must be a plain object'
      } catch { return 'agySettings inline JSON is invalid' }
    }
  }
  return null
}

export function register(reg: RouteRegistrar, services: HostServices): void {
  const { setOverride, notifyPicker, onConfigWritten } = services
  reg({ kind: 'exact', path: '/plugins/agy-link/config', handler: (req, res) => postJson(req, res, (body, raw) => {
    const key = strField(body, 'key')
    if (!ALLOWED_KEYS.has(key)) { sendJson(raw, 400, { error: 'key not settable' }); return }
    const validationError = validateConfigValue(key, body.value)
    if (validationError !== null) { sendJson(raw, 400, { error: validationError }); return }
    setOverride(key, body.value)
    onConfigWritten(key, body.value)
    if (PICKER_KEYS.has(key)) notifyPicker()
    sendJson(raw, 200, { ok: true, key, value: body.value })
  }) })
}
