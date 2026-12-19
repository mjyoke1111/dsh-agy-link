import type { Context } from '@deepseek-ai/cordis'
import { ORCHESTRATOR_ROLE_MODELS, type OrchestratorRole } from '../common/orchestrator.ts'
import { isEffortId } from '../common/reasoning.ts'
import type { HostServices } from './services.ts'

// DSH Go native Orchestrator picker. The bridge exists only on DSH Go local
// hosts; on Web/CLI hosts the same settings are edited from the Antigravity
// settings console. Both surfaces write the plugin's runtime-overrides.json.

const AUTO = 'auto'
const DEFAULT_PLANNER = 'gemini-4-neon'
const DEFAULT_EXECUTOR = 'gemini-4-hydrogen'
const DEFAULT_EFFORT = 'high'

const MODEL_SHORT: Record<string, string> = {
  'gemini-4-neon': 'Neon',
  'gemini-4-carbon': 'Carbon',
  'gemini-4-argon': 'Argon',
  'gemini-helium': 'Helium',
  'gemini-4-hydrogen': 'Hydrogen',
  'claude-opus-5-5': 'Opus',
  'claude-sonnet-5-5': 'Sonnet',
}
const MODEL_LABEL: Record<string, string> = {
  'gemini-4-neon': 'Gemini Neon',
  'gemini-4-carbon': 'Gemini Carbon',
  'gemini-4-argon': 'Gemini 4 Argon',
  'gemini-helium': 'Gemini Helium',
  'gemini-4-hydrogen': 'Gemini Hydrogen',
  'claude-opus-5-5': 'Claude Opus 5.5',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
}
const EFFORT_LABEL: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High (default)', xhigh: 'Extra (xhigh)', max: 'Max' }
const EFFORT_SHORT: Record<string, string> = { low: 'L', medium: 'M', high: 'H', xhigh: 'X', max: 'Max' }
const COST_NOTE = 'Ultra quota is shared by Neon, Carbon, Helium and Hydrogen. Helium and Hydrogen have the same API price ($1.50/$7.50 per 1M tokens), and Helium uses ~40% fewer output tokens — so it will not cost more on your Ultra plan.'

export interface OrchestratorNativeState {
  plannerModelRaw: string
  plannerEffortRaw: string
  executorModelRaw: string
  executorEffortRaw: string
  plannerModel: string
  plannerEffort: string
  executorModel: string
  executorEffort: string
  summary: string
  source: string
}

type Effect = { toast?: string; refresh?: boolean; patch?: Record<string, unknown> }
type SelectEvent = { value?: { value?: unknown } }
type DshGoPanelAction = (scope: unknown, event?: SelectEvent) => Effect
interface DshGoServiceLike {
  panel(id: string, def: {
    view: (scope: unknown, caps: { locale?: string }) => unknown
    data: (scope: unknown, emit: (data: Record<string, unknown>) => void) => (() => void) | void
    actions: Record<string, DshGoPanelAction>
  }): void
  strip(id: string, fn: (scope: unknown, emit: (value: { text: string; icon?: string }) => void) => (() => void) | void): void
}

const trim = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

function clampText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`
}

function shortModel(id: string): string {
  return MODEL_SHORT[id] ?? id
}

function shortEffort(id: string): string {
  return EFFORT_SHORT[id] ?? id
}

export function orchestratorNativeState(services: Pick<HostServices, 'getConfig'>): OrchestratorNativeState {
  const cfg = services.getConfig()
  const plannerModelRaw = trim(cfg.orchestratorPlannerModel)
  const plannerEffortRaw = trim(cfg.orchestratorPlannerEffort).toLowerCase()
  const executorModelRaw = trim(cfg.orchestratorExecutorModel)
  const executorEffortRaw = trim(cfg.orchestratorExecutorEffort).toLowerCase()
  const plannerModel = plannerModelRaw || DEFAULT_PLANNER
  const plannerEffort = plannerEffortRaw || DEFAULT_EFFORT
  const executorModel = executorModelRaw || DEFAULT_EXECUTOR
  const executorEffort = executorEffortRaw || DEFAULT_EFFORT
  const overridden = [plannerModelRaw, plannerEffortRaw, executorModelRaw, executorEffortRaw].some((v) => v !== '')
  const summary = clampText(
    `${shortModel(plannerModel)} ${shortEffort(plannerEffort)} → ${shortModel(executorModel)} ${shortEffort(executorEffort)}`,
    24,
  )
  return {
    plannerModelRaw,
    plannerEffortRaw,
    executorModelRaw,
    executorEffortRaw,
    plannerModel,
    plannerEffort,
    executorModel,
    executorEffort,
    summary,
    source: overridden ? 'Plugin override (agy-link)' : 'agy default',
  }
}

function modelOptions(role: OrchestratorRole, currentRaw: string): Array<{ value: string; label: string }> {
  const options = [{ value: AUTO, label: 'Auto (agy default)' }]
  for (const id of ORCHESTRATOR_ROLE_MODELS[role]) options.push({ value: id, label: MODEL_LABEL[id] ?? id })
  if (currentRaw !== '' && currentRaw !== AUTO && !options.some((o) => o.value === currentRaw)) {
    options.push({ value: currentRaw, label: MODEL_LABEL[currentRaw] ?? currentRaw })
  }
  return options
}

function effortOptions(
  services: HostServices, role: OrchestratorRole, modelRaw: string, effortRaw: string,
): Array<{ value: string; label: string }> {
  const modelId = modelRaw !== '' && modelRaw !== AUTO ? modelRaw : role === 'planner' ? DEFAULT_PLANNER : DEFAULT_EXECUTOR
  const entry = services.catalog.get().models.find((m) => m.id === modelId)
  const levels = entry?.efforts && entry.efforts.length > 0 ? [...entry.efforts] : ['low', 'medium', 'high', 'xhigh']
  const options = [{ value: AUTO, label: 'Auto (agy default)' }]
  for (const level of levels) options.push({ value: level, label: EFFORT_LABEL[level] ?? level })
  if (effortRaw !== '' && effortRaw !== AUTO && !options.some((o) => o.value === effortRaw)) {
    options.push({ value: effortRaw, label: EFFORT_LABEL[effortRaw] ?? effortRaw })
  }
  return options
}

function buildSnapshot(services: HostServices): Record<string, unknown> {
  const state = orchestratorNativeState(services)
  return {
    plannerModel: state.plannerModelRaw || AUTO,
    plannerEffort: state.plannerEffortRaw || AUTO,
    executorModel: state.executorModelRaw || AUTO,
    executorEffort: state.executorEffortRaw || AUTO,
    summary: state.summary,
    defaultSummary: `${shortModel(DEFAULT_PLANNER)} ${shortEffort(DEFAULT_EFFORT)} → ${shortModel(DEFAULT_EXECUTOR)} ${shortEffort(DEFAULT_EFFORT)}`,
    source: state.source,
    costNote: COST_NOTE,
  }
}

function buildView(services: HostServices): unknown {
  const state = orchestratorNativeState(services)
  return {
    v: 2,
    type: 'stack',
    title: 'Orchestrator',
    style: { gap: 'M' },
    children: [
      {
        type: 'stack',
        style: { card: 'surface', padding: 'M', gap: 'S' },
        children: [
          { type: 'text', text: 'Orchestrator pairing', style: { size: 'body', weight: 'semibold' } },
          {
            type: 'keyValue',
            items: [
              { label: 'Active pair', value: { $: 'data.summary' }, tone: 'info' },
              { label: 'agy default', value: { $: 'data.defaultSummary' } },
              { label: 'Source', value: { $: 'data.source' } },
            ],
          },
          {
            type: 'select',
            label: 'Planner model',
            bind: 'data.plannerModel',
            options: modelOptions('planner', state.plannerModelRaw),
            onChange: 'setPlannerModel',
          },
          {
            type: 'select',
            label: 'Planner effort',
            bind: 'data.plannerEffort',
            options: effortOptions(services, 'planner', state.plannerModelRaw, state.plannerEffortRaw),
            onChange: 'setPlannerEffort',
          },
          {
            type: 'select',
            label: 'Executor model',
            bind: 'data.executorModel',
            options: modelOptions('executor', state.executorModelRaw),
            onChange: 'setExecutorModel',
          },
          {
            type: 'select',
            label: 'Executor effort',
            bind: 'data.executorEffort',
            options: effortOptions(services, 'executor', state.executorModelRaw, state.executorEffortRaw),
            onChange: 'setExecutorEffort',
          },
        ],
      },
      { type: 'callout', tone: 'info', text: { $: 'data.costNote' } },
      {
        type: 'actions',
        items: [
          { label: 'Neon + Helium', action: 'presetNeonHelium', icon: 'sparkle' },
          { label: 'Reset default', action: 'resetDefault', icon: 'refresh' },
        ],
      },
    ],
  }
}

function applyOverrides(services: HostServices, patch: Record<string, string>, toast: string): Effect {
  for (const [key, value] of Object.entries(patch)) {
    services.setOverride(key, value)
    services.onConfigWritten(key, value)
  }
  return { refresh: true, patch: buildSnapshot(services), toast }
}

function modelEffortsFor(services: HostServices, modelId: string): readonly string[] | undefined {
  if (modelId === '') return undefined
  const entry = services.catalog.get().models.find((m) => m.id === modelId)
  return entry?.efforts ?? undefined
}

function registerOrchestratorNative(dshGo: DshGoServiceLike, services: HostServices): void {
  dshGo.panel('agy-orchestrator', {
    view: () => buildView(services),
    data: (_scope, emit) => {
      const push = (): void => { emit(buildSnapshot(services)) }
      push()
      const timer = setInterval(push, 5_000)
      timer.unref?.()
      return () => clearInterval(timer)
    },
    actions: {
      setPlannerModel: (_scope, event) => {
        const value = trim(event?.value?.value)
        if (value !== AUTO && !ORCHESTRATOR_ROLE_MODELS.planner.includes(value)) return { patch: buildSnapshot(services) }
        const nextModel = value === AUTO ? '' : value
        const patch: Record<string, string> = { orchestratorPlannerModel: nextModel }
        const currentEffort = trim(services.getConfig().orchestratorPlannerEffort).toLowerCase()
        const efforts = modelEffortsFor(services, nextModel)
        if (currentEffort !== '' && efforts !== undefined && !efforts.includes(currentEffort)) patch.orchestratorPlannerEffort = ''
        return applyOverrides(services, patch, 'Planner model updated')
      },
      setPlannerEffort: (_scope, event) => {
        const value = trim(event?.value?.value).toLowerCase()
        if (value !== AUTO && !isEffortId(value)) return { patch: buildSnapshot(services) }
        return applyOverrides(services, { orchestratorPlannerEffort: value === AUTO ? '' : value }, 'Planner effort updated')
      },
      setExecutorModel: (_scope, event) => {
        const value = trim(event?.value?.value)
        if (value !== AUTO && !ORCHESTRATOR_ROLE_MODELS.executor.includes(value)) return { patch: buildSnapshot(services) }
        const nextModel = value === AUTO ? '' : value
        const patch: Record<string, string> = { orchestratorExecutorModel: nextModel }
        const currentEffort = trim(services.getConfig().orchestratorExecutorEffort).toLowerCase()
        const efforts = modelEffortsFor(services, nextModel)
        if (currentEffort !== '' && efforts !== undefined && !efforts.includes(currentEffort)) patch.orchestratorExecutorEffort = ''
        return applyOverrides(services, patch, 'Executor model updated')
      },
      setExecutorEffort: (_scope, event) => {
        const value = trim(event?.value?.value).toLowerCase()
        if (value !== AUTO && !isEffortId(value)) return { patch: buildSnapshot(services) }
        return applyOverrides(services, { orchestratorExecutorEffort: value === AUTO ? '' : value }, 'Executor effort updated')
      },
      presetNeonHelium: () => applyOverrides(services, {
        orchestratorPlannerModel: 'gemini-4-neon',
        orchestratorPlannerEffort: 'high',
        orchestratorExecutorModel: 'gemini-helium',
        orchestratorExecutorEffort: 'high',
      }, 'Neon + Helium active'),
      resetDefault: () => applyOverrides(services, {
        orchestratorPlannerModel: '',
        orchestratorPlannerEffort: '',
        orchestratorExecutorModel: '',
        orchestratorExecutorEffort: '',
      }, 'agy default restored'),
    },
  })

  dshGo.strip('agy-orch-strip', (_scope, emit) => {
    const push = (): void => { emit({ text: orchestratorNativeState(services).summary, icon: 'sparkle' }) }
    push()
    const timer = setInterval(push, 5_000)
    timer.unref?.()
    return () => clearInterval(timer)
  })
}

export function registerDshGoNative(ctx: Context, services: HostServices): void {
  try {
    ctx.inject(['dshGo'], (sub) => {
      const dshGo = sub.get('dshGo') as DshGoServiceLike | undefined
      if (dshGo) registerOrchestratorNative(dshGo, services)
    })
  } catch {
    // DSH Go bridge is optional; Web/CLI hosts use the Antigravity console.
  }
}
