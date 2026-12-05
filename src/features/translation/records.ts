import { createHash } from 'node:crypto'
import { PROVIDER_ID } from '../../common/types.ts'
import type { TranslateResult, TranslationRecord, TurnAnswer } from './types.ts'

export const capOriginal = (text: string): string => (text.length <= 8_000 ? text : text.slice(0, 8_000) + '…')

export const cacheKey = (model: string, effort: string, language: string, text: string): string =>
  `${model}|${effort}|${language}|${createHash('sha256').update(text).digest('hex').slice(0, 32)}`

export function buildTranslationRecord({ turn, answer, res, now }: { turn: number; answer: TurnAnswer; res: TranslateResult; now: number }): TranslationRecord {
  const record: TranslationRecord = {
    version: 1, turn: null, sourceTurn: turn, anchorSeq: answer.anchorSeq, text: res.text,
    ...(answer.text.trim() ? { original: capOriginal(answer.text) } : {}),
    model: res.model, effort: res.effort, provider: PROVIDER_ID, durationMs: res.durationMs, createdAt: now,
  }
  if (answer.messageId !== undefined) record.messageId = answer.messageId
  if (res.accountId !== undefined) record.accountId = res.accountId
  if (answer.sourceModel !== undefined) record.sourceModel = answer.sourceModel
  return record
}
