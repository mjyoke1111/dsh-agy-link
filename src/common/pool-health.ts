export const AUTH_CONFIRM_STRIKES = 2
export const AUTH_REVERIFY_DELAY_MS = 10 * 60_000
export const AUTH_FAST_REVERIFY_MS = 2 * 60_000
export const AUTH_REVERIFY_MAX_MS = 30 * 60_000
export const authReverifyDelayMs = (attempts: number): number => Math.min(AUTH_FAST_REVERIFY_MS * 2 ** Math.min(Number.isFinite(attempts) ? Math.max(0, Math.floor(attempts)) : 0, 4), AUTH_REVERIFY_MAX_MS)
export const isTerminalAuthError = (message?: string): boolean => typeof message === 'string' && /\bTOS_VIOLATION\b|violation of Terms of Service/i.test(message)
export const isValidationRequiredAuthError = (message?: string): boolean => typeof message === 'string' && /\bVALIDATION_REQUIRED\b|verify your account|account verification required/i.test(message)
export interface AuthReverifyAccountLike { enabled: boolean; authRequired?: boolean; authError?: string; authMarkedAt?: number; quotaUnavailable?: { reason?: string } }

export function needsAuthReverify(account: AuthReverifyAccountLike, now = Date.now(), delayMs = AUTH_REVERIFY_DELAY_MS): boolean {
  if (!account.enabled || !account.authRequired) return false
  if (isTerminalAuthError(account.authError) || isValidationRequiredAuthError(account.authError)) return false
  const unavail = account.quotaUnavailable?.reason
  if (unavail === 'tos_violation' || unavail === 'validation_required') return false
  return typeof account.authMarkedAt !== 'number' || now - account.authMarkedAt > delayMs
}
