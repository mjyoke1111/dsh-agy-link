import { DEFAULT_FALLBACK_MODELS } from './model-lineup.ts'
import { splitEffortSuffix } from './reasoning.ts'

export interface OrchestratorRoleConfig { orchestratorPlannerModel?: string; orchestratorPlannerEffort?: string; orchestratorExecutorModel?: string; orchestratorExecutorEffort?: string }
export interface OrchestratorSettingsPayload { planner?: string; executor?: string }
export type OrchestratorRole = 'planner' | 'executor'

export const ORCHESTRATOR_ROLE_MODELS: Readonly<Record<OrchestratorRole, readonly string[]>> = {
  planner: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-argon', 'claude-opus-5-5'],
  executor: ['gemini-helium', 'gemini-4-hydrogen', 'gemini-4-neon', 'claude-sonnet-5-5'],
}

export function normalizeOrchestratorRoleModelId(modelId: string): string {
  const n = modelId.trim().toLowerCase().replace(/^agy\//, '').replace(/@default$/, '')
  return n ? splitEffortSuffix(n).base : ''
}

export const isOrchestratorRoleModel = (role: OrchestratorRole, modelId: string | undefined): boolean => {
  if (typeof modelId !== 'string') return false
  const base = normalizeOrchestratorRoleModelId(modelId)
  return base !== '' && ORCHESTRATOR_ROLE_MODELS[role].includes(base)
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const isOrchestratorModel = (modelId?: string): boolean => typeof modelId === 'string' && modelId.trim().toLowerCase().replace(/^agy\//, '').startsWith('gemini-pro-orchestrator')

export function resolveOrchestratorRoleSlug(model: string | undefined, effort: string | undefined, supportedEfforts?: readonly string[] | null): string | undefined {
  const trimmedModel = (model ?? '').trim()
  if (!trimmedModel) return undefined
  const cleanEffort = (effort ?? '').trim().toLowerCase()
  if (!cleanEffort) return trimmedModel
  if (supportedEfforts !== undefined) {
    const known = supportedEfforts?.map((e) => e.trim().toLowerCase()).filter(Boolean)
    if (!known || !known.length || !known.includes(cleanEffort)) return trimmedModel
    const split = splitEffortSuffix(trimmedModel)
    return `${split.effort !== undefined && known.includes(split.effort) ? split.base : trimmedModel}-${cleanEffort}`
  }
  if (trimmedModel.toLowerCase() === 'gpt-oss-120b-medium') return trimmedModel
  const split = splitEffortSuffix(trimmedModel)
  return `${split.effort !== undefined ? split.base : trimmedModel}-${cleanEffort}`
}

function defaultEffortsForModel(modelId: string): readonly string[] | undefined {
  const clean = modelId.trim().toLowerCase().replace(/^agy\//, '')
  if (!clean) return undefined
  const direct = DEFAULT_FALLBACK_MODELS.find((m) => m.id.toLowerCase() === clean)
  if (direct) return direct.efforts ?? []
  const split = splitEffortSuffix(clean)
  if (split.effort !== undefined) {
    const byBase = DEFAULT_FALLBACK_MODELS.find((m) => m.id.toLowerCase() === split.base)
    if (byBase) return byBase.efforts ?? []
  }
  return undefined
}

export function buildOrchestratorSettingsObject(cfg: OrchestratorRoleConfig, effortsForModel: (modelId: string) => readonly string[] | null | undefined = defaultEffortsForModel): OrchestratorSettingsPayload | undefined {
  const pm = cfg.orchestratorPlannerModel ?? '', em = cfg.orchestratorExecutorModel ?? ''
  const planner = resolveOrchestratorRoleSlug(pm, cfg.orchestratorPlannerEffort, effortsForModel(pm))
  const executor = resolveOrchestratorRoleSlug(em, cfg.orchestratorExecutorEffort, effortsForModel(em))
  if (planner === undefined && executor === undefined) return undefined
  return { ...(planner !== undefined ? { planner } : {}), ...(executor !== undefined ? { executor } : {}) }
}

function parseSettingsObject(raw: string, readFile?: (filePath: string) => string): Record<string, unknown> | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  let jsonText = trimmed
  if (!trimmed.startsWith('{')) {
    if (!readFile) return undefined
    try { jsonText = readFile(trimmed) } catch { return undefined }
  }
  try { const parsed = JSON.parse(jsonText); return isPlainObject(parsed) ? parsed : undefined } catch { return undefined }
}

export function mergeOrchestratorIntoAgySettings(baseSettings: string | undefined, orchestrator: OrchestratorSettingsPayload | undefined, readFile?: (filePath: string) => string): string | undefined {
  const trimmedBase = baseSettings?.trim() ?? ''
  if (!orchestrator || (orchestrator.planner === undefined && orchestrator.executor === undefined)) return trimmedBase || undefined
  const baseObj = trimmedBase ? parseSettingsObject(trimmedBase, readFile) : undefined
  if (!baseObj) return JSON.stringify({ orchestrator })
  return JSON.stringify({ ...baseObj, orchestrator: { ...(isPlainObject(baseObj.orchestrator) ? baseObj.orchestrator : {}), ...orchestrator } })
}
