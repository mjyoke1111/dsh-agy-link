import { Err } from '../../common/types.ts'
import type { TranslateFailureCode, TranslateResult } from './types.ts'

const CODE_MSGS: Record<string, string> = {
  [Err.AGY_NOT_INSTALLED]: 'agy binary not found — install it via https://antigravity.google/docs/cli/install',
  [Err.AUTH]: 'agy is not signed in — run /agy auth',
  [Err.AUX_DISABLED]: 'auxiliary calls are disabled for the antigravity route (allowAuxiliary: false)',
  [Err.RATE_LIMIT]: 'Antigravity quota exhausted on every available account',
  [Err.QUOTA]: 'Antigravity quota exhausted on every available account',
  [Err.EMPTY_RESPONSE]: 'the model returned nothing this time — retry',
}

export const failureText = (code: string | undefined, message: string | undefined): string =>
  message?.trim() ? message : (code ? CODE_MSGS[code] : undefined) ?? 'translation failed'

export function mapCode(raw: string | undefined): TranslateFailureCode {
  if (raw === Err.RATE_LIMIT || raw === Err.QUOTA) return 'NO_ACCOUNT'
  if (raw === Err.TIMEOUT) return 'TIMEOUT'
  if (raw === 'ABORTED') return 'ABORTED'
  if (raw === Err.AUX_DISABLED) return 'AUX_DISABLED'
  return 'AGY_ERROR'
}

export const emptyResult = (model: string, effort: string): TranslateResult =>
  ({ ok: false, text: '', model, effort, cached: false, durationMs: 0 })

export const sameModel = (a: string, b: string): boolean =>
  a.trim().toLowerCase().replace(/^.*\//, '') === b.trim().toLowerCase().replace(/^.*\//, '')
