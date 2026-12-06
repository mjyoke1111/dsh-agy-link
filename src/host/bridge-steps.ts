// Per-step capability leasing bridging DSH host tool-sets to agy MCP reverse bridge routes.
import { randomBytes } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { BridgeLease } from '../common/protocol.ts'
import { isPtcCollapsedSchemas, resolveStepSchemas, type PtcToolsServiceView } from './mcp-ptc.ts'

export type StepSchemas = NonNullable<GenerateOptions['tools']>
export interface StepToolSet { view(scope?: unknown): ReadonlyMap<string, unknown> }
export interface StepToolSelection { readonly declarations: readonly { name: string }[] }
interface AssemblyStep { agent: { session: { id: string } }; signal: AbortSignal; toolSet: StepToolSet; toolStep?: StepToolSelection; admittedNames?: readonly string[] }
export interface BridgeStep extends AssemblyStep { schemas: StepSchemas; runInInitiator?: <T>(fn: () => T) => T }
interface LeaseEntry { readonly stop: AbortController; readonly signal: AbortSignal; held: boolean; readonly release: (opts?: { keepStepAlive?: boolean }) => void }
type AgentsWithInitiator = { get(id: unknown): object | undefined; currentInitiator?(): unknown; withInitiator?<T>(agent: unknown, op: () => T): T }

const EMPTY_VIEW: ReadonlyMap<string, unknown> = new Map()
const sameNames = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((n, i) => n === b[i])
const sameAdmittedTools = (prev: AssemblyStep | undefined, next: { toolSet: StepToolSet; admittedNames?: readonly string[] }): boolean =>
  !!prev && (prev.toolSet === next.toolSet || sameNames(prev.admittedNames ?? [], next.admittedNames ?? []))

function admittedNamesOf(toolSet: StepToolSet, agent: { session: { id: string } } | undefined, toolStep: StepToolSelection | undefined): readonly string[] {
  if (toolStep) return toolStep.declarations.map((d) => d.name).sort()
  if (!agent) return []
  try { return [...toolSet.view(agent).keys()].sort() } catch { return [] }
}

function stepToolsOf(ctx: { agent?: { session: { id: string } }; toolSet?: StepToolSet; toolStep?: StepToolSelection }):
  { toolSet: StepToolSet; toolStep?: StepToolSelection; admittedNames: readonly string[] } | undefined {
  const toolStep = ctx.toolStep && Array.isArray(ctx.toolStep.declarations) ? ctx.toolStep : undefined
  if (ctx.toolSet) return { toolSet: ctx.toolSet, ...(toolStep ? { toolStep } : {}), admittedNames: admittedNamesOf(ctx.toolSet, ctx.agent, toolStep) }
  if (!toolStep) return undefined
  const declMap = new Map(toolStep.declarations.map((d) => [d.name, d] as const))
  return { toolStep, admittedNames: toolStep.declarations.map((d) => d.name).sort(), toolSet: { view: (s?: unknown) => (s !== undefined && s !== ctx.agent ? EMPTY_VIEW : declMap) } }
}

export class BridgeSteps {
  private readonly assemblies = new WeakMap<object, AssemblyStep>()
  private readonly owners = new WeakMap<object, { key: string; token: string }>()
  private readonly leases = new WeakMap<object, LeaseEntry>()
  private readonly active = new Map<string, BridgeStep & { stop: AbortController }>()

  private revoke(token: string): void { this.active.get(token)?.stop.abort(); this.active.delete(token) }

  capture(context: Partial<AssemblyStep>): void {
    const { agent, signal } = context, tools = stepToolsOf(context)
    if (!agent || !signal || !tools) return
    const prevAssembly = this.assemblies.get(agent), previous = this.owners.get(agent)
    if (previous && (prevAssembly?.signal !== signal || !sameAdmittedTools(prevAssembly, tools))) this.revoke(previous.token)
    this.assemblies.set(agent, { agent, signal, ...tools })
  }

  enter(
    agent: object | undefined, options: Pick<GenerateOptions, 'tools' | 'signal'> & { sessionId?: string; purpose?: string },
    runInInitiator?: <T>(fn: () => T) => T, onChange?: () => void,
  ) {
    const assembly = agent && this.assemblies.get(agent)
    if (!agent || !assembly || assembly.signal.aborted || !options.signal || options.signal !== assembly.signal
      || String(options.sessionId) !== String(assembly.agent.session.id) || (options.purpose && options.purpose !== 'chat')) return
    const prevLease = this.leases.get(agent)
    let handoff: LeaseEntry | undefined
    if (prevLease) {
      if (prevLease.held && !prevLease.stop.signal.aborted && prevLease.signal === assembly.signal) handoff = prevLease
      else prevLease.release()
    }
    const stop = new AbortController(), signal = AbortSignal.any([assembly.signal, stop.signal])
    const step: BridgeStep & { stop: AbortController } = {
      ...assembly, schemas: options.tools ?? [], signal, stop,
      ...(runInInitiator ? { runInInitiator: <T>(fn: () => T): T => (signal.aborted ? fn() : runInInitiator(fn)) } : {}),
    }
    let token: string | undefined, heldUntil: Promise<void> | undefined, released = false
    const notify = () => { try { onChange?.() } catch {} }
    const releaseHandoff = (keepStepAlive = false) => { if (handoff) { const prev = handoff; handoff = undefined; prev.release({ keepStepAlive }) } }
    const release = (opts?: { keepStepAlive?: boolean }) => {
      if (released) return
      released = true; assembly.signal.removeEventListener('abort', onTurnAbort)
      const wasActive = token !== undefined && this.active.get(token) === step
      if (opts?.keepStepAlive !== true) stop.abort()
      if (wasActive && token !== undefined) this.revoke(token)
      releaseHandoff()
      if (wasActive) notify()
    }
    const onTurnAbort = () => release()
    const entry: LeaseEntry = { stop, signal: assembly.signal, held: false, release }
    this.leases.set(agent, entry); assembly.signal.addEventListener('abort', onTurnAbort, { once: true })
    const hold = (until: Promise<void>) => { if (token !== undefined && !released && !stop.signal.aborted && !assembly.signal.aborted) { heldUntil = until; entry.held = true } }
    const close = () => {
      if (released) return
      if (heldUntil === undefined || assembly.signal.aborted || this.leases.get(agent) !== entry) { release(); return }
      const pending = heldUntil; heldUntil = undefined
      void pending.finally(() => release())
    }
    const bind = (key: string) => {
      step.signal.throwIfAborted()
      if (this.assemblies.get(agent) !== assembly) throw new Error('The host step has ended')
      if (this.leases.get(agent) !== entry) throw new Error('The host step has been superseded')
      let owner = this.owners.get(agent)
      if (!owner || owner.key !== key) { if (owner) this.revoke(owner.token); owner = { key, token: randomBytes(32).toString('hex') }; this.owners.set(agent, owner) }
      token = owner.token
      const prevActive = this.active.get(token)
      this.active.set(token, step)
      if (prevActive && prevActive !== step && !sameNames(prevActive.admittedNames ?? [], step.admittedNames ?? [])) prevActive.stop.abort()
      releaseHandoff(true); notify()
      return token
    }
    return { bind, hold, close, resume: () => { const owner = this.owners.get(agent); if (owner) bind(owner.key) } }
  }

  resolve(token: string): BridgeStep | undefined {
    const step = this.active.get(token)
    if (!step || step.signal.aborted) return undefined
    if (step.toolStep === undefined && (step.admittedNames?.length ?? 0) > 0) {
      try { if (step.toolSet.view(step.agent).size === 0) return undefined } catch { return undefined }
    }
    return step
  }

  toolSetOf(agent: object): StepToolSet | undefined { return this.assemblies.get(agent)?.toolSet }
}

export function observeBridgeAssemblies(ctx: Context, steps: BridgeSteps, enabled: () => boolean): void {
  const events = ctx as unknown as { on(event: 'system-prompt/assemble', fn: (p: unknown, c: Partial<AssemblyStep>, next: () => Promise<unknown>) => Promise<unknown>): void }
  events.on('system-prompt/assemble', async (_p, context, next) => { if (enabled()) steps.capture(context); return next() })
}

function boundaryFor(agents: AgentsWithInitiator | undefined, agent: object, sessionId: unknown): (<R>(fn: () => R) => R) | undefined {
  if (!agents || typeof agents.withInitiator !== 'function') return undefined
  if (typeof agents.currentInitiator === 'function') try { if (agents.currentInitiator() !== agent) return undefined } catch { return undefined }
  const alive = (): boolean => { try { return agents.get(sessionId) === agent } catch { return false } }
  return <R>(fn: () => R): R => (alive() ? agents.withInitiator!(agent, fn) : fn())
}

export function enterHostStep(ctx: Context, steps: BridgeSteps, options: Parameters<BridgeSteps['enter']>[1], serverName = '', onChange?: () => void) {
  if (!options.sessionId) return
  const agents = ctx.get('agents') as AgentsWithInitiator | undefined, agent = agents?.get(options.sessionId)
  const lease = steps.enter(agent, options, agent ? boundaryFor(agents, agent, options.sessionId) : undefined, onChange)
  if (!lease) return
  let bridgeTools: StepSchemas | undefined = options.tools
  if (agent && options.tools && isPtcCollapsedSchemas(options.tools)) {
    const toolsSvc = ctx.get('tools') as PtcToolsServiceView | undefined, toolSet = steps.toolSetOf(agent)
    if (toolsSvc && toolSet) bridgeTools = resolveStepSchemas({ agent, toolSet, schemas: options.tools }, toolsSvc)
  }
  return { ...lease, serverName, ...(bridgeTools ? { bridgeTools } : {}) }
}

export async function* withBridgeStep<T>(lease: BridgeLease | undefined, run: (lease?: BridgeLease) => AsyncIterable<T>) {
  try { yield* run(lease) } finally { lease?.close() }
}
