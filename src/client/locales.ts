/** Native DSH locale dictionaries for the Antigravity UI (12 languages). */
export const NS = 'agy-link'

import { zh, type AgyLocaleKey, type AgyDictionary } from './locales/zh.ts'
import { en } from './locales/en.ts'
import { ptBR } from './locales/ptBR.ts'
import { es } from './locales/es.ts'
import { ja } from './locales/ja.ts'
import { ko } from './locales/ko.ts'
import { fr } from './locales/fr.ts'
import { de } from './locales/de.ts'
import { ru } from './locales/ru.ts'
import { hi } from './locales/hi.ts'
import { bn } from './locales/bn.ts'
import { ar } from './locales/ar.ts'

export { zh, en, ptBR, es, ja, ko, fr, de, ru, hi, bn, ar, type AgyLocaleKey, type AgyDictionary }

export const CLIENT_LOCALE_LIST: ReadonlyArray<{ id: string; label: string; dict: AgyDictionary; addToHost?: boolean }> = [
  { id: 'zh', label: '中文', dict: zh },
  { id: 'en', label: 'English', dict: en },
  { id: 'pt-BR', label: 'Português (Brasil)', dict: ptBR, addToHost: true },
  { id: 'es', label: 'Español', dict: es, addToHost: true },
  { id: 'ja', label: '日本語', dict: ja, addToHost: true },
  { id: 'ko', label: '한국어', dict: ko, addToHost: true },
  { id: 'fr', label: 'Français', dict: fr, addToHost: true },
  { id: 'de', label: 'Deutsch', dict: de, addToHost: true },
  { id: 'ru', label: 'Русский', dict: ru, addToHost: true },
  { id: 'hi', label: 'हिन्दी', dict: hi, addToHost: true },
  { id: 'bn', label: 'বাংলা', dict: bn, addToHost: true },
  { id: 'ar', label: 'العربية', dict: ar, addToHost: true },
]

export const ALL_CLIENT_LOCALES: Readonly<Record<string, AgyDictionary>> = Object.fromEntries(
  CLIENT_LOCALE_LIST.map((entry) => [entry.id, entry.dict]),
)
