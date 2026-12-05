// `/tsl` — Gemini "plain language" translation of the current session output.
//
// Deliberately a top-level command (not an `/agy` sub-command): it is a quick,
// frequent action ("translate this jargon") and the short name is the point. Every
// invocation funnels into the same TranslationService the automatic post-turn
// hook and the per-message button use (spec: .spec/translation.md).
import type { CommandDefinition, CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import type { PluginConfig } from '../common/types.ts'
import { getCommandCopy, resolveCommandLocale } from '../common/command-locales.ts'
import type { TranslationService, TranslateTurnOptions } from './translate.ts'

export interface TslSessionAuto {
  get(sessionId: string): boolean | undefined
  set(sessionId: string, value: boolean | undefined): void
}

export interface TslCommandDeps {
  cfg: () => PluginConfig
  translate: () => TranslationService
  setOverride: (key: string, value: unknown) => void
  sessionAuto: TslSessionAuto
  sessions?: () => { get(id: unknown): unknown } | undefined
}

interface ParsedArgs {
  turn?: number
  text?: string
  full: boolean
  print: boolean
  persist: boolean
  force: boolean
  model?: string
  effort?: string
  lang?: string
  auto?: 'on' | 'off' | 'status'
  help: boolean
}

/** Parse the free-form tail of `/tsl`. Never throws: unknown tokens are text. */
export function parseTslArgs(raw: string): ParsedArgs {
  const out: ParsedArgs = { full: false, print: false, persist: true, force: false, help: false }
  const tokens = raw.trim().split(/\s+/).filter(Boolean)
  const loose: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!
    if (tok === '--full') out.full = true
    else if (tok === '--print') out.print = true
    else if (tok === '--no-persist') out.persist = false
    else if (tok === '--force') out.force = true
    else if (tok === 'help' || tok === '--help' || tok === '-h') out.help = true
    else if (tok === '--model' || tok === '--effort' || tok === '--lang' || tok === '--text') {
      const value = tokens[++i]
      if (value === undefined) continue
      if (tok === '--model') out.model = value
      else if (tok === '--effort') out.effort = value
      else if (tok === '--lang') out.lang = value
      else out.text = [value, ...tokens.slice(i + 1)].join(' ')
      if (tok === '--text') break
    } else if (tok === 'auto') {
      const mode = tokens[i + 1]
      if (mode === 'on' || mode === 'off') {
        out.auto = mode
        i++
      } else {
        out.auto = 'status'
      }
    } else if (/^\d+$/.test(tok) && out.turn === undefined) {
      out.turn = Number(tok)
    } else {
      loose.push(tok)
    }
  }
  if (out.text === undefined && loose.length > 0) out.text = loose.join(' ')
  return out
}

function ok(text: string): CommandResult {
  return { kind: 'success', text }
}

function err(text: string): CommandResult {
  return { kind: 'error', text }
}

function seconds(ms: number): string {
  return (Math.round(ms / 100) / 10).toString() + 's'
}

function headerFor(res: { model: string; effort: string; accountId?: string; cached: boolean; durationMs: number; recordSeq?: number | null; turn?: number }): string {
  const bits = ['`' + res.model + '`']
  if (res.effort !== '') bits.push(res.effort)
  if (res.accountId !== undefined && res.accountId !== '') bits.push('account `' + res.accountId + '`')
  bits.push(seconds(res.durationMs))
  if (res.cached) bits.push('cached')
  const turn = res.turn
  const where = turn !== undefined && res.recordSeq !== null && res.recordSeq !== undefined
    ? '\nLocation: below the final reply of turn ' + turn + ' (💠 Gemini translation)'
    : ''
  return '✅ Translation ready · ' + bits.join(' · ') + where
}

export function tslCommandDefinition(deps: TslCommandDeps): CommandDefinition {
  const copy = getCommandCopy(resolveCommandLocale(deps.cfg?.()?.commandLocale)).commands.tsl
  return {
    name: 'tsl',
    description: copy.description,
    // Mirror of issue #27: without `input` DSH's composer drops `/tsl <args>`
    // to a plain chat message instead of dispatching the command.
    input: { hint: copy.hint },
    handler: (invocation) => handle(deps, invocation),
  }
}

function currentSessionId(invocation?: CommandInvocation): string | undefined {
  const id = invocation?.agent?.id
  return id === undefined || id === null || String(id) === '' ? undefined : String(id)
}

function sessionOf(deps: TslCommandDeps, invocation?: CommandInvocation): unknown {
  const direct = invocation?.agent?.session
  if (direct !== undefined && direct !== null) return direct
  const id = currentSessionId(invocation)
  if (id === undefined) return undefined
  try {
    return deps.sessions?.()?.get(id)
  } catch {
    return undefined
  }
}

async function handle(deps: TslCommandDeps, invocation?: CommandInvocation): Promise<CommandResult> {
  const args = parseTslArgs(invocation?.rawInput ?? '')
  const service = deps.translate()
  const sessionId = currentSessionId(invocation)

  if (args.help) return ok(getCommandCopy(resolveCommandLocale(deps.cfg?.()?.commandLocale)).tslHelp)

  if (args.auto !== undefined) {
    if (sessionId === undefined) return err('Cannot identify the current session; `/tsl auto` must be run inside a session.')
    if (args.auto === 'status') {
      const override = deps.sessionAuto.get(sessionId)
      const effective = override ?? deps.cfg().autoTranslate
      return ok(
        '**Auto-translate (this session)**: ' +
          (effective ? 'on 🟢' : 'off ⚪') +
          (override === undefined ? ' (follows plugin setting)' : ' (session override)') +
          '\nToggle with `/tsl auto on` / `/tsl auto off`; plugin default is in Settings → Antigravity.',
      )
    }
    deps.sessionAuto.set(sessionId, args.auto === 'on')
    if (args.auto === 'on') {
      // Catch up immediately: the hook only reacts to NEW turn ends, so without
      // this the switch would appear to do nothing until the next turn.
      void service.translateLastTurn(sessionId, { persist: true }).catch(() => undefined)
      return ok('Auto-translate **enabled** for this session; translating the last turn now (a translation card will appear below the reply).')
    }
    return ok('Auto-translate **disabled** for this session.')
  }

  const opts: TranslateTurnOptions = {
    full: args.full,
    persist: args.persist,
    force: args.force,
    ...(args.model === undefined ? {} : { model: args.model }),
    ...(args.effort === undefined ? {} : { effort: args.effort }),
    ...(args.lang === undefined ? {} : { targetLanguage: args.lang }),
  }

  try {
    if (args.text !== undefined && args.text.trim() !== '') {
      const res = await service.translate({ text: args.text, ...(opts.model === undefined ? {} : { model: opts.model }), ...(opts.effort === undefined ? {} : { effort: opts.effort }), ...(opts.targetLanguage === undefined ? {} : { targetLanguage: opts.targetLanguage }), force: opts.force })
      if (!res.ok) return err('Translation failed: ' + (res.error ?? 'unknown error'))
      return ok(headerFor(res) + '\n\n---\n\n' + res.text)
    }

    if (sessionId === undefined) return err('Cannot identify the current session; `/tsl` must be run inside a session.')
    if (sessionOf(deps, invocation) === undefined) return err('Current session log is unavailable; please retry shortly.')

    const res =
      args.turn === undefined
        ? await service.translateLastTurn(sessionId, opts)
        : await service.translateTurn(sessionId, args.turn, opts)

    if (!res.ok) {
      if (res.code === 'TURN_NOT_FOUND') return err('No assistant reply available to translate (the turn may be empty or still running).')
      if (res.code === 'TRANSIENT') return err('The current turn is still running; wait for it to finish before translating.')
      return err('Translation failed: ' + (res.error ?? 'unknown error'))
    }
    const showBody = args.print || res.recordSeq === null || res.recordSeq === undefined
    return ok(headerFor(res) + (showBody ? '\n\n---\n\n' + res.text : ''))
  } catch (e) {
    return err('Translation failed: ' + (e instanceof Error ? e.message : String(e)))
  }
}
