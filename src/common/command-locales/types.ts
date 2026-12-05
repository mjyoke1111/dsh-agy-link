export const COMMAND_LOCALE_SETTINGS = ['auto', 'en', 'zh', 'es', 'pt-BR', 'ja', 'ko', 'fr', 'de', 'ru', 'hi', 'bn', 'ar'] as const
export type CommandLocaleSetting = (typeof COMMAND_LOCALE_SETTINGS)[number]
export type ResolvedCommandLocale = Exclude<CommandLocaleSetting, 'auto'>
export const COMMAND_KEYS = ['atw', 'tsl', 'aplan', 'agoal', 'agrill', 'aboost', 'aswarm', 'ateamwork', 'aschedule', 'abrowser', 'acmd', 'acompact', 'afork', 'alearn'] as const
export type LocalizedCommandKey = (typeof COMMAND_KEYS)[number]
export interface CommandCopyEntry { readonly description: string; readonly hint: string }
export interface CommandLocalePack {
  readonly commands: Readonly<Record<LocalizedCommandKey, CommandCopyEntry>>
  readonly atwHelp: string
  readonly tslHelp: string
}

export function packCommandLocale(rows: readonly (readonly [string, string])[], atwHelp: string, tslHelp: string): CommandLocalePack {
  const commands = {} as Record<LocalizedCommandKey, CommandCopyEntry>
  for (let i = 0; i < COMMAND_KEYS.length; i++) commands[COMMAND_KEYS[i]!] = { description: rows[i]![0], hint: rows[i]![1] }
  return { commands, atwHelp, tslHelp }
}

const PREFIX_MAP: ReadonlyArray<readonly [string, ResolvedCommandLocale]> = [
  ['en', 'en'], ['zh', 'zh'], ['es', 'es'], ['pt', 'pt-BR'], ['ja', 'ja'], ['ko', 'ko'],
  ['fr', 'fr'], ['de', 'de'], ['ru', 'ru'], ['hi', 'hi'], ['bn', 'bn'], ['ar', 'ar'],
]

export function normalizeCommandLocale(raw: unknown): CommandLocaleSetting | undefined {
  if (typeof raw !== 'string') return undefined
  const s = raw.trim().toLowerCase().replaceAll('_', '-')
  if (s === 'auto') return 'auto'
  for (const [prefix, target] of PREFIX_MAP) if (s === prefix || s.startsWith(prefix + '-')) return target
  return undefined
}

export function resolveCommandLocale(setting: CommandLocaleSetting | undefined = 'auto', env: NodeJS.ProcessEnv = process.env): ResolvedCommandLocale {
  if (setting && setting !== 'auto') return setting
  const raw = String(env.LC_ALL ?? env.LC_MESSAGES ?? env.LANG ?? '').trim().toLowerCase().replaceAll('_', '-')
  for (const [prefix, target] of PREFIX_MAP) if (raw.startsWith(prefix)) return target
  return 'en'
}
