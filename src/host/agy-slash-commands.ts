// Top-level `/a*` command suite mirroring Antigravity CLI slash commands without colliding with DSH core.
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
  deps: () => CommandDeps; armForcedPlan: (sessionId: string) => void
  clearForcedPlan?: (sessionId: string) => void; planMode?: () => { enter?: (agent: unknown) => unknown } | undefined
}
interface FollowupAgentLike { id?: unknown; options?: { provider?: unknown }; model?: { current?: () => { provider?: unknown } | undefined }; followup?: (msg: ReturnType<typeof createUserMessage>) => void }

const GOAL_CONTROL_ACTIONS = new Set(['status', 'set', 'create', 'edit', 'pause', 'resume', 'complete', 'clear'])
const WS_RE = /\s+/, HELP_LIST_RE = /^(?:list|--help|help)$/i, SLASH_CMD_RE = /^(\/[a-z][a-z0-9_-]*)(?:[ \t]+([\s\S]*))?$/i, GOAL_PREFIX_RE = /^(?:set|create)\s+/i

function toCommandContext(sub: string, rawInput: string, invocation?: CommandInvocation): CommandContext {
  const trimmed = rawInput.trim(), parts = [sub, ...(trimmed ? trimmed.split(WS_RE).filter(Boolean) : [])]
  return { sub, arg: parts[1] ?? '', parts, raw: trimmed ? `/agy ${sub} ${trimmed}` : `/agy ${sub}`, ...(invocation ? { invocation } : {}) }
}

function validateAgyProvider(agent: FollowupAgentLike | undefined): string | null {
  const provider = agent?.model?.current?.()?.provider ?? agent?.options?.provider
  if (typeof provider === 'string' && provider !== '' && provider !== PROVIDER_ID) {
    return [
      '**This /a* shortcut needs an Antigravity session.**', '',
      `Current session provider: \`${provider}\`. The command was not executed.`, '',
      `Switch this session's model to Antigravity (\`${PROVIDER_ID}\`), then run the same command again.`,
      `The \`/agy ...\` commands work in every session; only the \`/a*\` shortcuts require Antigravity.`,
    ].join('\n')
  }
  return null
}

function dispatchUserTurn(invocation: CommandInvocation | undefined, text: string, requireAgy: boolean): CommandResult {
  const agent = invocation?.agent as FollowupAgentLike | undefined
  if (!agent || typeof agent.followup !== 'function') return err('No active DSH conversation agent is available to receive this command.')
  if (requireAgy) { const mismatch = validateAgyProvider(agent); if (mismatch) return err(mismatch) }
  const attachments = (invocation?.attachments ?? []) as unknown as Array<{ type: 'image'; attachment: unknown }>
  agent.followup(createUserMessage({ content: [{ type: 'text', text }, ...(attachments as never[])], source: { kind: 'user' } }))
  return { kind: 'success' }
}

function buildDirectSpec(
  name: string, targetCmd: string, description: string, hint: string, requireInput: boolean, getDeps: () => CommandDeps,
  transformText?: (raw: string, deps: CommandDeps, invocation?: CommandInvocation) => string | CommandResult,
  onDispatchFailed?: (invocation?: CommandInvocation) => void,
): CommandDefinition {
  return {
    name, description, input: { hint, images: true },
    handler: async (inv) => {
      const raw = (inv.rawInput ?? '').trim()
      if (requireInput && !raw) return err(`Usage: /${name} ${hint}`)
      if (!transformText) return dispatchUserTurn(inv, raw ? `/${targetCmd} ${raw}` : `/${targetCmd}`, true)
      const out = transformText(raw, getDeps(), inv)
      if (typeof out !== 'string') return out
      try { const res = dispatchUserTurn(inv, out, true); if (res.kind !== 'success') onDispatchFailed?.(inv); return res }
      catch (e) { onDispatchFailed?.(inv); throw e }
    },
  }
}

function formatSwarmForward(raw: string, deps: CommandDeps): string | CommandResult {
  const sub = parseSwarmSubcommand(raw)
  if (sub) {
    const res = readSwarmStatus({ homes: resolveSwarmHomes(deps), mode: sub.mode, all: sub.all, json: sub.json, ...(sub.windowMinutes !== undefined ? { windowMinutes: sub.windowMinutes } : {}) })
    return res.ok ? ok(res.text) : err(res.text)
  }
  const notes = ['dsh-agy-link: keep worker concurrency compact under shared credential slots.']
  if (!deps.cfg().backgroundWakeup) notes.push('backgroundWakeup is off — enable `/agy wakeup on` if detached workers should auto-wake this session.')
  return `/swarm ${raw}\n\n[${notes.join(' ')}]`
}

const formatScheduleForward = (raw: string, deps: CommandDeps): string =>
  deps.cfg().backgroundWakeup ? `/schedule ${raw}` : `/schedule ${raw}\n\n[dsh-agy-link: backgroundWakeup is off — enable \`/agy wakeup on\` so scheduled timers can wake this session across turns.]`

function formatRawCmd(raw: string, deps: CommandDeps): string | CommandResult {
  if (!raw || HELP_LIST_RE.test(raw)) {
    const cmds = deps.acpStatus?.().availableCommands ?? []
    if (!cmds.length) return ok('**/acmd** — Pass any Antigravity slash command directly into this conversation.\nUsage: `/acmd </command args>` (or `/acmd command args`). No live ACP command list captured yet.')
    return ok(['**Advertised ACP Commands (`agy`)**', ...cmds.map((c) => `- \`/${c.name}\`${c.inputHint ? ` \`${c.inputHint}\`` : ''}${c.description ? ` — ${c.description}` : ''}`)].join('\n'))
  }
  const normalized = raw.startsWith('/') ? raw : `/${raw}`
  return SLASH_CMD_RE.test(normalized) ? normalized : err('Invalid slash command syntax. Expected `/acmd </command> [args]` (single-segment command name).')
}

async function handleAgoalCommand(deps: CommandDeps, inv?: CommandInvocation): Promise<CommandResult> {
  const raw = (inv?.rawInput ?? '').trim()
  if (!raw) return handleGoal(deps, toCommandContext('goal', 'status', inv))
  const firstWord = (raw.split(WS_RE)[0] ?? '').toLowerCase(), agent = inv?.agent as FollowupAgentLike | undefined
  if (GOAL_CONTROL_ACTIONS.has(firstWord)) {
    const res = handleGoal(deps, toCommandContext('goal', raw, inv))
    if (res.kind !== 'success' || (firstWord !== 'set' && firstWord !== 'create')) return res
    const objective = raw.replace(GOAL_PREFIX_RE, '').trim()
    return objective && typeof agent?.followup === 'function' ? dispatchUserTurn(inv, objective, false) : res
  }
  const createRes = handleGoal(deps, toCommandContext('goal', `set ${raw}`, inv))
  return createRes.kind === 'success' && typeof agent?.followup === 'function' ? dispatchUserTurn(inv, raw, false) : createRes
}

export function agySlashCommandDefinitions({ deps, armForcedPlan, clearForcedPlan, planMode }: AgySlashCommandsOpts): CommandDefinition[] {
  const c = getCommandCopy(resolveCommandLocale(deps?.()?.cfg?.()?.commandLocale)).commands
  return [
    buildDirectSpec('aplan', 'plan', c.aplan.description, c.aplan.hint, false, deps, (raw, _d, inv) => {
      const agent = inv?.agent as FollowupAgentLike | undefined
      if (!agent || typeof agent.followup !== 'function') return err('No active DSH conversation agent is available to receive this command.')
      const mismatch = validateAgyProvider(agent)
      if (mismatch) return err(mismatch)
      const sid = inv?.agent?.id ? String(inv.agent.id) : ''
      if (sid) armForcedPlan(sid)
      try { if (inv?.agent) planMode?.()?.enter?.(inv.agent) } catch { /* host optional */ }
      return raw ? `/plan ${raw}` : '/plan'
    }, (inv) => { const sid = (inv?.agent as FollowupAgentLike | undefined)?.id; if (sid !== undefined && String(sid) !== '') clearForcedPlan?.(String(sid)) }),
    { name: 'agoal', description: c.agoal.description, input: { hint: c.agoal.hint, images: true }, handler: (inv) => handleAgoalCommand(deps(), inv) },
    buildDirectSpec('agrill', 'grill-me', c.agrill.description, c.agrill.hint, false, deps),
    buildDirectSpec('aboost', 'boost', c.aboost.description, c.aboost.hint, false, deps),
    buildDirectSpec('aswarm', 'swarm', c.aswarm.description, c.aswarm.hint, true, deps, formatSwarmForward),
    buildDirectSpec('ateamwork', 'teamwork', c.ateamwork.description, c.ateamwork.hint, true, deps),
    buildDirectSpec('aschedule', 'schedule', c.aschedule.description, c.aschedule.hint, true, deps, formatScheduleForward),
    buildDirectSpec('abrowser', 'browser', c.abrowser.description, c.abrowser.hint, true, deps),
    buildDirectSpec('acmd', 'acmd', c.acmd.description, c.acmd.hint, false, deps, formatRawCmd),
    { name: 'acompact', description: c.acompact.description, input: { hint: c.acompact.hint }, handler: (inv) => handleCompact(deps(), toCommandContext('compact', inv.rawInput ?? '', inv)) },
    { name: 'afork', description: c.afork.description, input: { hint: c.afork.hint }, handler: (inv) => handleFork(deps(), toCommandContext('fork', inv.rawInput ?? '', inv)) },
    { name: 'alearn', description: c.alearn.description, input: { hint: c.alearn.hint }, handler: (inv) => handleLearn(deps(), toCommandContext('learn', inv.rawInput ?? '', inv)) },
  ]
}
