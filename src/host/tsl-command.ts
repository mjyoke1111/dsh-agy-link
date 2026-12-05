import type { CommandDefinition, CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import type { PluginConfig } from '../common/types.ts'
import { getCommandCopy, resolveCommandLocale } from '../common/command-locales.ts'
import type { TranslationService, TranslateTurnOptions } from './translate.ts'

export interface TslSessionAuto { get(sessionId: string): boolean | undefined; set(sessionId: string, value: boolean | undefined): void }
export interface TslCommandDeps { cfg: () => PluginConfig; translate: () => TranslationService; setOverride: (key: string, value: unknown) => void; sessionAuto: TslSessionAuto; sessions?: () => { get(id: unknown): unknown } | undefined }
interface ParsedArgs { turn?: number; text?: string; full: boolean; print: boolean; persist: boolean; force: boolean; model?: string; effort?: string; lang?: string; auto?: 'on' | 'off' | 'status'; help: boolean }

export function parseTslArgs(raw: string): ParsedArgs {
  const out: ParsedArgs = { full: false, print: false, persist: true, force: false, help: false }
  const tokens = raw.trim().split(/\s+/).filter(Boolean), loose: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!
    if (tok === '--full') out.full = true
    else if (tok === '--print') out.print = true
    else if (tok === '--no-persist') out.persist = false
    else if (tok === '--force') out.force = true
    else if (tok === 'help' || tok === '--help' || tok === '-h') out.help = true
    else if (tok === '--model' || tok === '--effort' || tok === '--lang' || tok === '--text') {
      const val = tokens[++i]
      if (val === undefined) continue
      if (tok === '--model') out.model = val
      else if (tok === '--effort') out.effort = val
      else if (tok === '--lang') out.lang = val
      else { out.text = [val, ...tokens.slice(i + 1)].join(' '); break }
    } else if (tok === 'auto') {
      const m = tokens[i + 1]
      if (m === 'on' || m === 'off') { out.auto = m; i++ } else out.auto = 'status'
    } else if (/^\d+$/.test(tok) && out.turn === undefined) out.turn = Number(tok)
    else loose.push(tok)
  }
  if (out.text === undefined && loose.length) out.text = loose.join(' ')
  return out
}

const ok = (text: string): CommandResult => ({ kind: 'success', text })
const err = (text: string): CommandResult => ({ kind: 'error', text })
const headerFor = (r: { model: string; effort: string; accountId?: string; cached: boolean; durationMs: number; recordSeq?: number | null; turn?: number }): string => {
  const bits = ['`' + r.model + '`', ...(r.effort ? [r.effort] : []), ...(r.accountId ? ['account `' + r.accountId + '`'] : []), `${Math.round(r.durationMs / 100) / 10}s`, ...(r.cached ? ['cached'] : [])]
  return `✅ Translation ready · ${bits.join(' · ')}${r.turn !== undefined && r.recordSeq != null ? `\nLocation: below the final reply of turn ${r.turn} (💠 Gemini translation)` : ''}`
}

export function tslCommandDefinition(deps: TslCommandDeps): CommandDefinition {
  const copy = getCommandCopy(resolveCommandLocale(deps.cfg?.()?.commandLocale)).commands.tsl
  return { name: 'tsl', description: copy.description, input: { hint: copy.hint }, handler: (inv) => handle(deps, inv) }
}

const currentSessionId = (inv?: CommandInvocation): string | undefined => { const id = inv?.agent?.id; return id == null || String(id) === '' ? undefined : String(id) }
const sessionOf = (deps: TslCommandDeps, inv?: CommandInvocation): unknown => {
  if (inv?.agent?.session != null) return inv.agent.session
  const id = currentSessionId(inv)
  if (id === undefined) return undefined
  try { return deps.sessions?.()?.get(id) } catch { return undefined }
}

async function handle(deps: TslCommandDeps, inv?: CommandInvocation): Promise<CommandResult> {
  const args = parseTslArgs(inv?.rawInput ?? ''), service = deps.translate(), sessionId = currentSessionId(inv)
  if (args.help) return ok(getCommandCopy(resolveCommandLocale(deps.cfg?.()?.commandLocale)).tslHelp)
  if (args.auto !== undefined) {
    if (sessionId === undefined) return err('Cannot identify the current session; `/tsl auto` must be run inside a session.')
    if (args.auto === 'status') {
      const ov = deps.sessionAuto.get(sessionId), eff = ov ?? deps.cfg().autoTranslate
      return ok(`**Auto-translate (this session)**: ${eff ? 'on 🟢' : 'off ⚪'}${ov === undefined ? ' (follows plugin setting)' : ' (session override)'}\nToggle with \`/tsl auto on\` / \`/tsl auto off\`; plugin default is in Settings → Antigravity.`)
    }
    deps.sessionAuto.set(sessionId, args.auto === 'on')
    if (args.auto === 'on') { void service.translateLastTurn(sessionId, { persist: true }).catch(() => undefined); return ok('Auto-translate **enabled** for this session; translating the last turn now (a translation card will appear below the reply).') }
    return ok('Auto-translate **disabled** for this session.')
  }
  const opts: TranslateTurnOptions = { full: args.full, persist: args.persist, force: args.force, ...(args.model === undefined ? {} : { model: args.model }), ...(args.effort === undefined ? {} : { effort: args.effort }), ...(args.lang === undefined ? {} : { targetLanguage: args.lang }) }
  try {
    if (args.text?.trim()) {
      const res = await service.translate({ text: args.text, ...(opts.model === undefined ? {} : { model: opts.model }), ...(opts.effort === undefined ? {} : { effort: opts.effort }), ...(opts.targetLanguage === undefined ? {} : { targetLanguage: opts.targetLanguage }), force: opts.force })
      return res.ok ? ok(`${headerFor(res)}\n\n---\n\n${res.text}`) : err('Translation failed: ' + (res.error ?? 'unknown error'))
    }
    if (sessionId === undefined) return err('Cannot identify the current session; `/tsl` must be run inside a session.')
    if (sessionOf(deps, inv) === undefined) return err('Current session log is unavailable; please retry shortly.')
    const res = args.turn === undefined ? await service.translateLastTurn(sessionId, opts) : await service.translateTurn(sessionId, args.turn, opts)
    if (!res.ok) {
      if (res.code === 'TURN_NOT_FOUND') return err('No assistant reply available to translate (the turn may be empty or still running).')
      if (res.code === 'TRANSIENT') return err('The current turn is still running; wait for it to finish before translating.')
      return err('Translation failed: ' + (res.error ?? 'unknown error'))
    }
    return ok(headerFor(res) + (args.print || res.recordSeq == null ? `\n\n---\n\n${res.text}` : ''))
  } catch (e) { return err('Translation failed: ' + (e instanceof Error ? e.message : String(e))) }
}
