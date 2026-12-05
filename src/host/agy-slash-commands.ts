// Full top-level `a`-prefix command suite mirroring Antigravity CLI slash
// commands & workflows without colliding with DSH core or community plugins.
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { CommandDefinition, CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import { DIRECT_AGY_SLASH_COMMANDS } from '../common/agy-slash-list.ts'
import { getCommandCopy, resolveCommandLocale } from '../common/command-locales.ts'
import { PROVIDER_ID } from '../common/types.ts'
import { handleGoal } from './commands/session.ts'
import { err, ok, type CommandContext, type CommandDeps } from './commands/shared.ts'
import { handleCompact, handleFork, handleLearn } from './commands/slash-bridge.ts'
import { parseSwarmSubcommand, readSwarmStatus, resolveSwarmHomes } from './commands/swarm-status.ts'

export { DIRECT_AGY_SLASH_COMMANDS }

export interface AgySlashCommandsOpts {
  deps: () => CommandDeps
  armForcedPlan: (sessionId: string) => void
  clearForcedPlan?: (sessionId: string) => void
  planMode?: () => { enter?: (agent: unknown) => unknown } | undefined
}

interface FollowupAgentLike {
  id?: unknown
  options?: { provider?: unknown }
  model?: { current?: () => { provider?: unknown } | undefined }
  followup?: (msg: ReturnType<typeof createUserMessage>) => void
}

const GOAL_CONTROL_ACTIONS = new Set(['status', 'set', 'create', 'edit', 'pause', 'resume', 'complete', 'clear'])

function toCommandContext(sub: string, rawInput: string, invocation?: CommandInvocation): CommandContext {
  const trimmed = rawInput.trim()
  const restParts = trimmed === '' ? [] : trimmed.split(/\s+/).filter(Boolean)
  const parts = [sub, ...restParts]
  return {
    sub,
    arg: parts[1] ?? '',
    parts,
    raw: trimmed === '' ? `/agy ${sub}` : `/agy ${sub} ${trimmed}`,
    ...(invocation ? { invocation } : {}),
  }
}

function validateAgyProvider(agent: FollowupAgentLike | undefined): string | null {
  const provider = agent?.model?.current?.()?.provider ?? agent?.options?.provider
  if (typeof provider === 'string' && provider !== '' && provider !== PROVIDER_ID) {
    // The DSH command API has no per-session menu filter, so the /a* catalog is
    // always listed. Make the mismatch self-explanatory instead of repeating a
    // terse error: say what happened, why, and the exact next step (issue #241).
    return [
      '**This /a* shortcut needs an Antigravity session.**',
      '',
      `Current session provider: \`${provider}\`. The command was not executed.`,
      '',
      `Switch this session's model to Antigravity (\`${PROVIDER_ID}\`), then run the same command again.`,
      `The \`/agy ...\` commands work in every session; only the \`/a*\` shortcuts require Antigravity.`,
    ].join('\n')
  }
  return null
}

function dispatchUserTurn(
  invocation: CommandInvocation | undefined,
  text: string,
  requireAgy: boolean,
): CommandResult {
  const agent = invocation?.agent as FollowupAgentLike | undefined
  if (!agent || typeof agent.followup !== 'function') {
    return err('No active DSH conversation agent is available to receive this command.')
  }
  if (requireAgy) {
    const mismatch = validateAgyProvider(agent)
    if (mismatch) return err(mismatch)
  }
  const attachments = (invocation?.attachments ?? []) as unknown as Array<{ type: 'image'; attachment: unknown }>
  const msg = createUserMessage({
    content: [{ type: 'text', text }, ...(attachments as never[])],
    source: { kind: 'user' },
  })
  agent.followup(msg)
  return { kind: 'success' }
}

function buildDirectSpec(
  name: string,
  targetCmd: string,
  description: string,
  hint: string,
  requireInput: boolean,
  getDeps: () => CommandDeps,
  transformText?: (raw: string, deps: CommandDeps, invocation?: CommandInvocation) => string | CommandResult,
  onDispatchFailed?: (invocation?: CommandInvocation) => void,
): CommandDefinition {
  return {
    name,
    description,
    input: { hint, images: true },
    handler: async (invocation) => {
      const raw = (invocation.rawInput ?? '').trim()
      if (requireInput && raw === '') return err(`Usage: /${name} ${hint}`)
      if (transformText) {
        const out = transformText(raw, getDeps(), invocation)
        if (typeof out !== 'string') return out
        try {
          const res = dispatchUserTurn(invocation, out, true)
          if (res.kind !== 'success') onDispatchFailed?.(invocation)
          return res
        } catch (e) {
          onDispatchFailed?.(invocation)
          throw e
        }
      }
      const line = raw !== '' ? `/${targetCmd} ${raw}` : `/${targetCmd}`
      return dispatchUserTurn(invocation, line, true)
    },
  }
}

function formatSwarmForward(raw: string, deps: CommandDeps): string | CommandResult {
  const sub = parseSwarmSubcommand(raw)
  if (sub) {
    const res = readSwarmStatus({
      homes: resolveSwarmHomes(deps),
      mode: sub.mode,
      all: sub.all,
      json: sub.json,
      ...(sub.windowMinutes !== undefined ? { windowMinutes: sub.windowMinutes } : {}),
    })
    return res.ok ? ok(res.text) : err(res.text)
  }
  const notes = ['dsh-agy-link: keep worker concurrency compact under shared credential slots.']
  if (!deps.cfg().backgroundWakeup) {
    notes.push('backgroundWakeup is off — enable `/agy wakeup on` if detached workers should auto-wake this session.')
  }
  return `/swarm ${raw}\n\n[${notes.join(' ')}]`
}

function formatScheduleForward(raw: string, deps: CommandDeps): string {
  if (deps.cfg().backgroundWakeup) return `/schedule ${raw}`
  return `/schedule ${raw}\n\n[dsh-agy-link: backgroundWakeup is off — enable \`/agy wakeup on\` so scheduled timers can wake this session across turns.]`
}

function formatRawCmd(raw: string, deps: CommandDeps): string | CommandResult {
  if (raw === '' || /^list$/i.test(raw) || /^--help$/i.test(raw) || /^help$/i.test(raw)) {
    const cmds = deps.acpStatus?.().availableCommands ?? []
    if (cmds.length === 0) {
      return ok('**/acmd** — Pass any Antigravity slash command directly into this conversation.\nUsage: `/acmd </command args>` (or `/acmd command args`). No live ACP command list captured yet.')
    }
    const lines = cmds.map((c) => `- \`/${c.name}\`${c.inputHint ? ` \`${c.inputHint}\`` : ''}${c.description ? ` — ${c.description}` : ''}`)
    return ok(['**Advertised ACP Commands (`agy`)**', ...lines].join('\n'))
  }
  const normalized = raw.startsWith('/') ? raw : `/${raw}`
  const m = /^(\/[a-z][a-z0-9_-]*)(?:[ \t]+([\s\S]*))?$/i.exec(normalized)
  if (!m) {
    return err('Invalid slash command syntax. Expected `/acmd </command> [args]` (single-segment command name).')
  }
  return normalized
}

async function handleAgoalCommand(deps: CommandDeps, invocation?: CommandInvocation): Promise<CommandResult> {
  const raw = (invocation?.rawInput ?? '').trim()
  if (raw === '') return handleGoal(deps, toCommandContext('goal', 'status', invocation))
  const firstWord = (raw.split(/\s+/)[0] ?? '').toLowerCase()
  if (GOAL_CONTROL_ACTIONS.has(firstWord)) {
    const res = handleGoal(deps, toCommandContext('goal', raw, invocation))
    if (res.kind !== 'success' || (firstWord !== 'set' && firstWord !== 'create')) return res
    const objective = raw.replace(/^(?:set|create)\s+/i, '').trim()
    const agent = invocation?.agent as FollowupAgentLike | undefined
    if (objective !== '' && typeof agent?.followup === 'function') {
      return dispatchUserTurn(invocation, objective, false)
    }
    return res
  }
  const createRes = handleGoal(deps, toCommandContext('goal', `set ${raw}`, invocation))
  if (createRes.kind !== 'success') return createRes
  const agent = invocation?.agent as FollowupAgentLike | undefined
  if (typeof agent?.followup === 'function') {
    return dispatchUserTurn(invocation, raw, false)
  }
  return createRes
}

/** Register the full `a`-prefix Antigravity command catalog (except `/atw`, owned by btw-command). */
export function agySlashCommandDefinitions(opts: AgySlashCommandsOpts): CommandDefinition[] {
  const { deps, armForcedPlan, clearForcedPlan, planMode } = opts
  const c = getCommandCopy(resolveCommandLocale(deps?.()?.cfg?.()?.commandLocale)).commands
  return [
    buildDirectSpec('aplan', 'plan', c.aplan.description, c.aplan.hint, false, deps, (raw, _d, inv) => {
      const agent = inv?.agent as FollowupAgentLike | undefined
      if (!agent || typeof agent.followup !== 'function') {
        return err('No active DSH conversation agent is available to receive this command.')
      }
      const mismatch = validateAgyProvider(agent)
      if (mismatch) return err(mismatch)
      const sid = inv?.agent?.id ? String(inv.agent.id) : ''
      if (sid !== '') armForcedPlan(sid)
      try { if (inv?.agent) planMode?.()?.enter?.(inv.agent) } catch { /* host optional */ }
      return raw !== '' ? `/plan ${raw}` : '/plan'
    }, (inv) => {
      const sid = (inv?.agent as FollowupAgentLike | undefined)?.id
      if (sid !== undefined && String(sid) !== '') clearForcedPlan?.(String(sid))
    }),
    {
      name: 'agoal',
      description: c.agoal.description,
      input: { hint: c.agoal.hint, images: true },
      handler: (invocation) => handleAgoalCommand(deps(), invocation),
    },
    buildDirectSpec('agrill', 'grill-me', c.agrill.description, c.agrill.hint, false, deps),
    buildDirectSpec('aboost', 'boost', c.aboost.description, c.aboost.hint, false, deps),
    buildDirectSpec('aswarm', 'swarm', c.aswarm.description, c.aswarm.hint, true, deps, formatSwarmForward),
    buildDirectSpec('ateamwork', 'teamwork', c.ateamwork.description, c.ateamwork.hint, true, deps),
    buildDirectSpec('aschedule', 'schedule', c.aschedule.description, c.aschedule.hint, true, deps, formatScheduleForward),
    buildDirectSpec('abrowser', 'browser', c.abrowser.description, c.abrowser.hint, true, deps),
    buildDirectSpec('acmd', 'acmd', c.acmd.description, c.acmd.hint, false, deps, formatRawCmd),
    {
      name: 'acompact',
      description: c.acompact.description,
      input: { hint: c.acompact.hint },
      handler: (invocation) => handleCompact(deps(), toCommandContext('compact', invocation.rawInput ?? '', invocation)),
    },
    {
      name: 'afork',
      description: c.afork.description,
      input: { hint: c.afork.hint },
      handler: (invocation) => handleFork(deps(), toCommandContext('fork', invocation.rawInput ?? '', invocation)),
    },
    {
      name: 'alearn',
      description: c.alearn.description,
      input: { hint: c.alearn.hint },
      handler: (invocation) => handleLearn(deps(), toCommandContext('learn', invocation.rawInput ?? '', invocation)),
    },
  ]
}
