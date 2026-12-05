// Top-level `/atw` command mirroring agy's read-only `/btw <question>` experience.
import type { CommandDefinition, CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import type { BtwService } from '../features/btw/service.ts'
import { getCommandCopy, resolveCommandLocale, type CommandLocaleSetting } from '../common/command-locales.ts'

export interface BtwCommandDeps {
  btw: () => BtwService
  isWebActive?: () => boolean
  inline?: () => boolean
  locale?: () => CommandLocaleSetting
}
export interface ParsedBtwArgs {
  action: 'ask' | 'open' | 'copy' | 'clear' | 'dismiss' | 'help'
  question: string; wait: boolean; inline: boolean; card: boolean; newThread: boolean; model?: string; effort?: string
}

const WS_RE = /\s+/
const ok = (text?: string): CommandResult => (text === undefined ? { kind: 'success' } : { kind: 'success', text })
const err = (text: string): CommandResult => ({ kind: 'error', text })
const emptyArgs = (action: ParsedBtwArgs['action']): ParsedBtwArgs => ({ action, question: '', wait: false, inline: false, card: false, newThread: false })

export function parseBtwArgs(raw: string): ParsedBtwArgs {
  const trimmed = raw.trim()
  if (!trimmed) return emptyArgs('open')
  const tokens = trimmed.split(WS_RE).filter(Boolean)
  const first = tokens[0]!.toLowerCase()
  if (tokens.length === 1) {
    if (first === 'help' || first === '--help' || first === '-h') return emptyArgs('help')
    if (first === 'copy' || first === 'clear') return emptyArgs(first)
    if (first === 'dismiss' || first === 'close') return emptyArgs('dismiss')
  }
  let wait = false, inline = false, card = false, newThread = false, model: string | undefined, effort: string | undefined
  const rest: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!
    if (tok === '--wait' || tok === '--print' || tok === '-p') wait = true
    else if (tok === '--inline') { inline = true; card = false }
    else if (tok === '--card') { card = true; inline = false }
    else if (tok === '--new') newThread = true
    else if (tok === '--model' && i + 1 < tokens.length) model = tokens[++i]
    else if (tok === '--effort' && i + 1 < tokens.length) effort = tokens[++i]
    else rest.push(tok)
  }
  const question = rest.join(' ').trim()
  return { action: question ? 'ask' : 'open', question, wait, inline, card, newThread, ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}) }
}

const sessionIdOf = (invocation?: CommandInvocation): string => {
  const id = invocation?.agent?.id
  return id == null || String(id).trim() === '' ? 'global' : String(id)
}

export function btwCommandDefinition(deps: BtwCommandDeps): CommandDefinition {
  const copy = getCommandCopy(resolveCommandLocale(deps.locale?.())).commands.atw
  return { name: 'atw', description: copy.description, input: { hint: copy.hint }, handler: (inv) => handleBtwCommand(deps, inv) }
}

async function handleBtwCommand(deps: BtwCommandDeps, invocation?: CommandInvocation): Promise<CommandResult> {
  const parsed = parseBtwArgs(invocation?.rawInput ?? ''), btw = deps.btw(), sessionId = sessionIdOf(invocation)
  switch (parsed.action) {
    case 'help': return ok(getCommandCopy(resolveCommandLocale(deps.locale?.())).atwHelp)
    case 'clear': btw.clear(sessionId); return ok('Cleared `/atw` side questions for this session.')
    case 'dismiss': btw.dismiss(sessionId, false); return ok('Dismissed `/atw` card.')
    case 'copy': {
      const view = btw.view(sessionId)
      const cur = view.entries[view.activeIndex] ?? view.entries[view.entries.length - 1]
      return cur?.answer.trim() ? ok(cur.answer) : err('No `/atw` answer available in this session yet.')
    }
    case 'open': {
      if (btw.view(sessionId).entries.length > 0 || deps.isWebActive?.()) { btw.dismiss(sessionId, true); return ok('Opened `/atw` card.') }
      return err('Usage: /atw <side question>')
    }
    case 'ask': {
      const req = {
        sessionId, question: parsed.question,
        followUp: !parsed.newThread && btw.view(sessionId).entries.length > 0, newThread: parsed.newThread,
        ...(parsed.model !== undefined ? { model: parsed.model } : {}),
        ...(parsed.effort !== undefined ? { effort: parsed.effort } : {}),
      }
      const useInline = parsed.inline ? true : parsed.card ? false : (parsed.wait || Boolean(deps.inline?.()))
      if (!useInline && deps.isWebActive?.()) { btw.start(req); return ok(parsed.question) }
      const entry = await btw.ask(req)
      if (entry.status === 'aborted') return err('Side question aborted.')
      if (entry.status === 'error') return err(`Side question failed: ${entry.error ?? 'unknown error'}`)
      return ok(`**Side Answer (\`/atw\`)**\n\n${entry.answer}`)
    }
  }
}
