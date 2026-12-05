// Multilingual descriptions, input hints, and help copy for all top-level
// slash commands registered by dsh-agy-link (/atw, /tsl, and /a*).
// Supports 12 languages: en, zh, es, pt-BR, ja, ko, fr, de, ru, hi, bn, ar.
export {
  COMMAND_LOCALE_SETTINGS,
  normalizeCommandLocale,
  resolveCommandLocale,
  type CommandCopyEntry,
  type CommandLocalePack,
  type CommandLocaleSetting,
  type LocalizedCommandKey,
  type ResolvedCommandLocale,
} from './command-locales/types.ts'
import type { CommandLocalePack, ResolvedCommandLocale } from './command-locales/types.ts'
import { EN_PACK } from './command-locales/en.ts'
import { ZH_PACK } from './command-locales/zh.ts'
import { ES_PACK } from './command-locales/es.ts'
import { PT_BR_PACK } from './command-locales/pt-BR.ts'
import { JA_PACK } from './command-locales/ja.ts'
import { KO_PACK } from './command-locales/ko.ts'
import { FR_PACK } from './command-locales/fr.ts'
import { DE_PACK } from './command-locales/de.ts'
import { RU_PACK } from './command-locales/ru.ts'
import { HI_PACK } from './command-locales/hi.ts'
import { BN_PACK } from './command-locales/bn.ts'
import { AR_PACK } from './command-locales/ar.ts'

const PACKS: Readonly<Record<ResolvedCommandLocale, CommandLocalePack>> = {
  en: EN_PACK,
  zh: ZH_PACK,
  es: ES_PACK,
  'pt-BR': PT_BR_PACK,
  ja: JA_PACK,
  ko: KO_PACK,
  fr: FR_PACK,
  de: DE_PACK,
  ru: RU_PACK,
  hi: HI_PACK,
  bn: BN_PACK,
  ar: AR_PACK,
}

export function getCommandCopy(locale: ResolvedCommandLocale): CommandLocalePack {
  return PACKS[locale] ?? EN_PACK
}
