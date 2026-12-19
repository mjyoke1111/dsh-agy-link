import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildFallbackCatalog } from '../../src/domain/models/parse.ts'
import { DEFAULT_FALLBACK_MODELS, defaultConfig, type PluginConfig } from '../../src/common/types.ts'
import { registerDshGoNative } from '../../src/host/dsh-go-native.ts'

function setup() {
  const cfg: PluginConfig = { ...defaultConfig() }
  const overrides: Record<string, unknown> = {}
  const written: string[] = []
  const services = {
    getConfig: () => cfg,
    setOverride: (key: string, value: unknown) => { (cfg as unknown as Record<string, unknown>)[key] = value; overrides[key] = value },
    onConfigWritten: (key: string) => { written.push(key) },
    catalog: { get: () => ({ source: 'fallback' as const, models: buildFallbackCatalog(DEFAULT_FALLBACK_MODELS), discoveredAt: 0 }) },
  }
  let panelId = ''
  let panel: { view: (scope: unknown, caps: { locale?: string }) => unknown; data: (scope: unknown, emit: (d: Record<string, unknown>) => void) => (() => void) | void; actions: Record<string, (scope: unknown, event?: { value?: { value?: unknown } }) => Record<string, unknown>> } | undefined
  let stripId = ''
  let strip: ((scope: unknown, emit: (v: { text: string; icon?: string }) => void) => (() => void) | void) | undefined
  const dshGo = {
    panel: (id: string, def: typeof panel) => { panelId = id; panel = def },
    strip: (id: string, fn: typeof strip) => { stripId = id; strip = fn },
  }
  const ctx = { inject: (_deps: string[], cb: (sub: { get: (name: string) => unknown }) => void) => cb({ get: (name: string) => (name === 'dshGo' ? dshGo : undefined) }) }
  registerDshGoNative(ctx as never, services as never)
  assert.ok(panel)
  assert.ok(strip)
  return { cfg, overrides, written, panelId, panel: panel!, stripId, strip: strip!, services }
}

test('DSH Go native Orchestrator panel exposes Planner/Executor controls and Helium as executor', () => {
  const { panelId: id, panel } = setup()
  assert.equal(id, 'agy-orchestrator')
  type SelectNode = { type: string; label?: string; options?: Array<{ value: string }> }
  type StackNode = { type: string; children?: Array<SelectNode | StackNode> }
  const view = panel.view({}, { locale: 'en-US' }) as StackNode
  assert.equal(view.type, 'stack')
  const stack = view.children?.find((c): c is StackNode => c.type === 'stack')
  const selects = (stack?.children ?? []).filter((c): c is SelectNode => c.type === 'select')
  assert.deepEqual(selects.map((s) => s.label), ['Planner model', 'Planner effort', 'Executor model', 'Executor effort'])
  assert.ok(selects[2]?.options?.some((o) => o.value === 'gemini-helium'), 'executor model dropdown includes Helium')
  assert.ok(selects[0]?.options?.some((o) => o.value === 'auto'), 'Auto (agy default) is offered')
})

test('DSH Go native Orchestrator panel reads defaults and writes overrides', () => {
  const { panel, overrides, written } = setup()
  let snapshot: Record<string, unknown> | undefined
  const stop = panel.data({ sessionId: 's1' }, (d) => { snapshot = d })
  assert.equal(snapshot?.summary, 'Neon H → Hydrogen H')
  assert.equal(snapshot?.source, 'agy default')
  assert.equal(snapshot?.plannerModel, 'auto')
  if (typeof stop === 'function') stop()

  const preset = panel.actions.presetNeonHelium!(null)
  assert.equal(preset.toast, 'Neon + Helium active')
  assert.deepEqual(overrides, {
    orchestratorPlannerModel: 'gemini-4-neon',
    orchestratorPlannerEffort: 'high',
    orchestratorExecutorModel: 'gemini-helium',
    orchestratorExecutorEffort: 'high',
  })
  assert.equal((preset.patch as Record<string, unknown>).summary, 'Neon H → Helium H')
  assert.equal((preset.patch as Record<string, unknown>).source, 'Plugin override (agy-link)')
  assert.ok(written.includes('orchestratorExecutorModel'))

  const reset = panel.actions.resetDefault!(null)
  assert.equal(reset.toast, 'agy default restored')
  assert.equal((reset.patch as Record<string, unknown>).summary, 'Neon H → Hydrogen H')
  assert.equal(overrides.orchestratorPlannerModel, '')
  assert.equal(overrides.orchestratorExecutorModel, '')
})

test('DSH Go native Orchestrator actions validate model/effort and auto maps to empty override', () => {
  const { panel, overrides } = setup()
  panel.actions.setExecutorModel!(null, { value: { value: 'gemini-helium' } })
  assert.equal(overrides.orchestratorExecutorModel, 'gemini-helium')
  panel.actions.setExecutorEffort!(null, { value: { value: 'xhigh' } })
  assert.equal(overrides.orchestratorExecutorEffort, 'xhigh')
  panel.actions.setExecutorModel!(null, { value: { value: 'gemini-helium' } })
  assert.equal(overrides.orchestratorExecutorModel, 'gemini-helium')
  panel.actions.setExecutorEffort!(null, { value: { value: 'auto' } })
  assert.equal(overrides.orchestratorExecutorEffort, '')
  panel.actions.setPlannerModel!(null, { value: { value: 'not-a-role-model' } })
  assert.notEqual(overrides.orchestratorPlannerModel, 'not-a-role-model')
})

test('DSH Go native Orchestrator strip shows the active pair within 24 chars', () => {
  const { strip } = setup()
  const seen: Array<{ text: string; icon?: string }> = []
  const stop = strip(null, (v) => { seen.push(v) })
  assert.equal(seen[0]?.text, 'Neon H → Hydrogen H')
  assert.ok((seen[0]?.text.length ?? 0) <= 24)
  if (typeof stop === 'function') stop()
})
