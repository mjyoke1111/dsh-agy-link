import { randomUUID } from 'node:crypto'
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { err, ok, type CommandContext, type CommandDeps, type GoalServiceLike, type GoalViewLike } from './shared.ts'

type SessionEv = { type: string; data?: unknown }
type GoalSession = { header?: { cwd?: string }; log?: readonly SessionEv[]; events?: readonly SessionEv[]; snapshotEvents?: () => readonly SessionEv[]; ownEvents?: () => readonly SessionEv[]; append?: (t: string, d: unknown) => unknown }
type GoalObj = { id: string; revision: number; objective: string; phase: string; maxGoalRounds?: number; blockedReason?: { code?: string; message: string } }
type GoalChangeData = { operation?: string; goal?: GoalObj; roundsStarted?: number; createdAt?: number; updatedAt?: number }

const GOAL_USAGE = 'Usage: /agy goal [status|set <objective>|edit <objective>|pause|resume|complete|clear]'
const PHASE_EMOJI: Record<string, string> = { active: '🟢', paused: '⏸️', blocked: '🚫', complete: '✅' }

const resolveSession = (deps: CommandDeps, inv?: CommandContext['invocation']): GoalSession | undefined =>
  (inv?.agent?.session as GoalSession | undefined) ?? (inv?.agent?.id ? (deps.sessions?.()?.get(inv.agent.id) as GoalSession | undefined) : undefined)
const readEvents = (s: GoalSession): readonly SessionEv[] | undefined => s.snapshotEvents?.() ?? s.ownEvents?.() ?? s.log ?? s.events

function latestGoalState(events: readonly SessionEv[] | undefined): { latest: GoalChangeData | null; roundsStarted: number } {
  if (!events) return { latest: null, roundsStarted: 0 }
  let idx = -1, latest: GoalChangeData | null = null
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]
    if (ev?.type === 'goal/change' && ev.data && typeof ev.data === 'object' && (ev.data as { kind?: string }).kind === 'goal/change') {
      latest = ev.data as GoalChangeData; idx = i; break
    }
  }
  if (!latest || latest.operation === 'clear' || !latest.goal) return { latest, roundsStarted: 0 }
  let roundsStarted = latest.roundsStarted ?? 0
  for (let i = idx + 1; i < events.length; i++) {
    const ev = events[i]
    if (ev?.type !== 'user/message' || !ev.data || typeof ev.data !== 'object') continue
    const src = (ev.data as { source?: { kind?: string; goalId?: string; revision?: number; round?: number } }).source
    if (src?.kind === 'goal' && src.goalId === latest.goal.id && src.revision === latest.goal.revision && typeof src.round === 'number' && src.round > roundsStarted) roundsStarted = src.round
  }
  return { latest, roundsStarted }
}

function renderGoalStatus(goal: GoalViewLike, roundsStarted: number): CommandResult {
  return ok([
    `**DSH Goal Status** (${PHASE_EMOJI[goal.phase] ?? '⚪'} \`${goal.phase}\`)`,
    `- **Goal ID**: \`${goal.id}\` (rev ${goal.revision})`,
    `- **Objective**: ${goal.objective}`,
    `- **Rounds**: ${roundsStarted} / ${goal.maxGoalRounds ?? 256}`,
    ...(goal.activation !== undefined ? [`- **Activation**: \`${goal.activation}\``] : []),
    ...(goal.blockedReason ? [`- **Blocked Reason**: ${goal.blockedReason.message}`] : []),
  ].join('\n'))
}

function extractGoalRest(ctx: CommandContext, action: string): string {
  const raw = (ctx.raw ?? '').trim()
  if (raw) {
    const after = raw.replace(/^(?:\/agy\s+)?goal\s*/i, '').trim(), re = new RegExp(`^${action}\\s*`, 'i')
    if (re.test(after)) return after.replace(re, '').trim()
  }
  return ctx.parts.slice(2).join(' ').trim()
}

function resolveLiveAgent(deps: CommandDeps, inv?: CommandContext['invocation']): unknown | undefined {
  const id = (inv?.agent as { id?: unknown } | undefined)?.id
  const registered = id !== undefined ? deps.agents?.()?.get(id) : undefined
  return inv?.agent?.session ? (registered ?? inv.agent) : registered
}

function handleGoalViaService(goals: GoalServiceLike, agent: unknown, action: string, ctx: CommandContext): CommandResult {
  try {
    const cur = goals.get(agent), ref = cur ? { id: cur.id, revision: cur.revision } : undefined
    if (action === 'status') return cur ? renderGoalStatus(cur, cur.roundsStarted ?? 0) : ok('**DSH Goal Status**: No active goal in this session.')
    if (action === 'set' || action === 'create') {
      const objective = extractGoalRest(ctx, action)
      if (!objective) return err(`Goal objective is required. ${GOAL_USAGE}`)
      if (cur && cur.phase !== 'complete') return err(`A goal is already \`${cur.phase}\`. Use \`/agy goal edit <objective>\` or \`/agy goal clear\` first.`)
      const created = goals.create(agent, { objective })
      return ok(`🟢 Created goal \`${created.id}\`: ${created.objective}`)
    }
    if (action === 'edit') {
      const objective = extractGoalRest(ctx, 'edit')
      if (!objective) return err(`Goal editing requires a replacement objective. ${GOAL_USAGE}`)
      if (!cur) return err('No active goal to edit.')
      if (cur.phase === 'complete') { const r = goals.create(agent, { objective }); return ok(`🟢 Created goal \`${r.id}\`: ${r.objective}`) }
      const edited = goals.edit(agent, ref!, { objective })
      return ok(`✏️ Updated goal \`${edited.id}\` (rev ${edited.revision}): ${edited.objective}`)
    }
    if (action === 'complete') {
      if (!cur) return err('No active goal to complete.')
      if (cur.phase === 'complete') return ok(`✅ Goal \`${cur.id}\` is already complete.`)
      goals.complete(agent, ref!)
      return ok(`✅ Marked goal \`${cur.id}\` as complete. Automatic continuation rounds stopped.`)
    }
    if (action === 'pause') {
      if (!cur) return err('No active goal to pause.')
      if (cur.phase === 'paused') return ok(`⏸️ Goal \`${cur.id}\` is already paused.`)
      if (cur.phase !== 'active') return err(`Cannot pause goal \`${cur.id}\` from phase \`${cur.phase}\`; expected \`active\`.`)
      goals.pause(agent, ref!)
      return ok(`⏸️ Paused goal \`${cur.id}\`.`)
    }
    if (action === 'resume') {
      if (!cur) return err('No active goal to resume.')
      if (cur.phase === 'active' && cur.activation === 'armed') return ok(`▶️ Goal \`${cur.id}\` is already active and armed.`)
      if (cur.phase === 'complete') return err(`Cannot resume completed goal \`${cur.id}\`. Create a new goal instead.`)
      goals.resume(agent, ref!)
      return ok(`▶️ Resumed goal \`${cur.id}\`.`)
    }
    if (action === 'clear') {
      if (!cur) return ok('No active goal to clear.')
      goals.clear(agent, ref!)
      return ok(`Cleared goal \`${cur.id}\`.`)
    }
    return err(`Unknown goal action \`${action}\`. ${GOAL_USAGE}`)
  } catch (e) { return err(e instanceof Error ? e.message : String(e)) }
}

function appendGoal(s: GoalSession, operation: 'create' | 'edit' | 'complete' | 'pause' | 'resume', goal: GoalObj & { maxGoalRounds: number }, roundsStarted: number, createdAt: number, prevUpdatedAt: number): boolean {
  if (typeof s.append !== 'function') return false
  s.append('goal/change', {
    kind: 'goal/change', version: 1, operation,
    goal: { id: goal.id, revision: goal.revision, objective: goal.objective, phase: goal.phase, maxGoalRounds: goal.maxGoalRounds, ...(goal.phase === 'blocked' && goal.blockedReason ? { blockedReason: goal.blockedReason } : {}) },
    roundsStarted, createdAt, updatedAt: Math.max(Date.now(), prevUpdatedAt),
  })
  return true
}

export function handleGoal(deps: CommandDeps, ctx: CommandContext): CommandResult {
  const action = (ctx.arg || 'status').toLowerCase()
  const goals = deps.goals?.(), liveAgent = goals ? resolveLiveAgent(deps, ctx.invocation) : undefined
  if (goals && liveAgent) return handleGoalViaService(goals, liveAgent, action, ctx)
  const session = resolveSession(deps, ctx.invocation)
  if (!session) return err('No active DSH session available for goal command.')
  const { latest, roundsStarted } = latestGoalState(readEvents(session))
  const cur = latest && latest.operation !== 'clear' ? latest.goal : null
  const createNew = (objective: string): CommandResult => {
    const id = `goal-${randomUUID()}`, now = Date.now()
    return appendGoal(session, 'create', { id, revision: 1, objective, phase: 'active', maxGoalRounds: 256 }, 0, now, now)
      ? ok(`🟢 Created goal \`${id}\`: ${objective}`) : err('Session cannot append events.')
  }
  const transition = (op: 'edit' | 'complete' | 'pause' | 'resume', patch: Partial<GoalObj>, okMsg: string): CommandResult => {
    const created = latest!.createdAt ?? Date.now(), prevUp = latest!.updatedAt ?? created
    const next = { id: cur!.id, revision: cur!.revision + 1, objective: patch.objective ?? cur!.objective, phase: patch.phase ?? cur!.phase, maxGoalRounds: patch.maxGoalRounds ?? cur!.maxGoalRounds ?? 256, ...(patch.blockedReason ? { blockedReason: patch.blockedReason } : {}) }
    return appendGoal(session, op, next, roundsStarted, created, prevUp) ? ok(okMsg) : err('Session cannot append events.')
  }
  if (action === 'status') return cur && latest ? renderGoalStatus(cur, roundsStarted) : ok('**DSH Goal Status**: No active goal in this session.')
  if (action === 'set' || action === 'create') {
    const obj = extractGoalRest(ctx, action)
    if (!obj) return err(`Goal objective is required. ${GOAL_USAGE}`)
    if (cur && cur.phase !== 'complete') return err(`A goal is already \`${cur.phase}\`. Use \`/agy goal edit <objective>\` or \`/agy goal clear\` first.`)
    return createNew(obj)
  }
  if (action === 'edit') {
    const obj = extractGoalRest(ctx, 'edit')
    if (!obj) return err(`Goal editing requires a replacement objective. ${GOAL_USAGE}`)
    if (!cur || !latest) return err('No active goal to edit.')
    return cur.phase === 'complete' ? createNew(obj) : transition('edit', { objective: obj, blockedReason: cur.blockedReason }, `✏️ Updated goal \`${cur.id}\` (rev ${cur.revision + 1}): ${obj}`)
  }
  if (action === 'complete') {
    if (!cur || !latest) return err('No active goal to complete.')
    if (cur.phase === 'complete') return ok(`✅ Goal \`${cur.id}\` is already complete.`)
    return transition('complete', { phase: 'complete' }, `✅ Marked goal \`${cur.id}\` as complete. Automatic continuation rounds stopped.`)
  }
  if (action === 'pause') {
    if (!cur || !latest) return err('No active goal to pause.')
    if (cur.phase === 'paused') return ok(`⏸️ Goal \`${cur.id}\` is already paused.`)
    if (cur.phase !== 'active') return err(`Cannot pause goal \`${cur.id}\` from phase \`${cur.phase}\`; expected \`active\`.`)
    return transition('pause', { phase: 'paused' }, `⏸️ Paused goal \`${cur.id}\`.`)
  }
  if (action === 'resume') {
    if (!cur || !latest) return err('No active goal to resume.')
    if (cur.phase === 'complete') return err(`Cannot resume completed goal \`${cur.id}\`. Create a new goal instead.`)
    if (cur.phase === 'active') return ok(`▶️ Goal \`${cur.id}\` is already active.`)
    const maxRounds = cur.maxGoalRounds ?? 256
    if (roundsStarted >= maxRounds) return err(`Goal \`${cur.id}\` exhausted ${maxRounds} goal rounds.`)
    return transition('resume', { phase: 'active', maxGoalRounds: maxRounds }, `▶️ Resumed goal \`${cur.id}\`.`)
  }
  if (action === 'clear') {
    if (!cur) return ok('No active goal to clear.')
    if (typeof session.append !== 'function') return err('Session cannot append events.')
    session.append('goal/change', { kind: 'goal/change', version: 1, operation: 'clear', cleared: { id: cur.id, revision: cur.revision + 1 }, clearedAt: Math.max(Date.now(), latest?.updatedAt ?? latest?.createdAt ?? 0) })
    return ok(`Cleared goal \`${cur.id}\`.`)
  }
  return err(`Unknown goal action \`${action}\`. ${GOAL_USAGE}`)
}

function dropMostRecentBinding(store: ReturnType<CommandDeps['store']>): { key: string; conversationId: string } | null {
  const all = store.all(), keys = Object.keys(all)
  if (!keys.length) return null
  const key = keys.reduce((a, b) => ((all[a]?.updatedAt ?? 0) >= (all[b]?.updatedAt ?? 0) ? a : b)), dropped = all[key]
  if (!dropped) return null
  store.delete(key)
  return { key, conversationId: dropped.conversationId }
}

function dropSessionBindings(store: ReturnType<CommandDeps['store']>, sessionId: string): number {
  let count = 0
  for (const k of Object.keys(store.all())) if (k === sessionId || k.startsWith(`${sessionId}:`)) { store.delete(k); count++ }
  return count
}

export function handleSession(deps: CommandDeps, ctx: CommandContext): CommandResult {
  const action = (ctx.arg || 'info').toLowerCase()
  const sessionId = ctx.invocation?.agent?.id ? String(ctx.invocation.agent.id) : undefined
  const session = resolveSession(deps, ctx.invocation)
  if (action === 'info') {
    const lines = ['**DSH Session & agy Bridge Info**']
    if (sessionId) {
      lines.push(`- **Session ID**: \`${sessionId}\``)
      if (session?.header?.cwd) lines.push(`- **Workspace CWD**: \`${session.header.cwd}\``)
      const matches = Object.entries(deps.store().all()).filter(([k, v]) => (k === sessionId || k.startsWith(`${sessionId}:`)) && v != null).sort(([, a], [, b]) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      const b = matches[0]?.[1]
      if (b) lines.push(`- **Bound agy Conversation**: \`${b.conversationId}\``, `- **Bound Model**: \`${b.model || 'default'}\``, `- **Last Message Count**: ${b.lastMessageCount}`, `- **Last Updated**: ${new Date(b.updatedAt).toLocaleTimeString()}`, ...(matches.length > 1 ? [`- **Account Bindings**: ${matches.length}`] : []))
      else lines.push('- **Bound agy Conversation**: *(none - next turn starts fresh)*')
      const events = session ? readEvents(session) : undefined
      if (events) lines.push(`- **Total Session Events**: ${events.length}`)
    } else lines.push('- Current session ID could not be identified from invocation context.')
    return ok(lines.join('\n'))
  }
  if (action === 'clear') {
    if (!sessionId) {
      const d = dropMostRecentBinding(deps.store())
      return ok(d ? `Dropped binding for session \`${d.key}\` (agy conversation \`${d.conversationId}\`). Next turn starts fresh.` : 'No conversation bindings yet.')
    }
    const n = dropSessionBindings(deps.store(), sessionId)
    return ok(`Dropped ${n > 0 ? `${n}` : 'any'} agy conversation binding${n > 0 ? '(s)' : ''} for session \`${sessionId}\`. Next turn will start a fresh agy conversation.`)
  }
  return err(`Unknown session action \`${action}\`. Usage: /agy session [info|clear]`)
}

export function handleClear(deps: CommandDeps, ctx: CommandContext): CommandResult {
  const sessionId = ctx.invocation?.agent?.id ? String(ctx.invocation.agent.id) : undefined
  if (sessionId && dropSessionBindings(deps.store(), sessionId) > 0) return ok(`Dropped binding for session \`${sessionId}\`. The next turn starts a fresh agy conversation.`)
  const d = dropMostRecentBinding(deps.store())
  return ok(d ? `Dropped binding for session \`${d.key}\` — agy conversation ${d.conversationId}. The next turn starts a fresh agy conversation.` : 'No conversation bindings yet.')
}
