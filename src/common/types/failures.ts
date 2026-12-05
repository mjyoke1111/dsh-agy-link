export const isAuthoritativeAuthError = (message: string): boolean =>
  /\b(?:invalid_grant|invalid_client|unauthorized_client|token_revoked|account_disabled|user_disabled|TOS_VIOLATION|VALIDATION_REQUIRED|revoked)\b|token has been expired or revoked|violation of Terms of Service|verify your account|account verification required/i.test(message)

export const looksLikeNetworkError = (message: string): boolean =>
  /dial tcp|fetch failed|econn(?:refused|reset|aborted)|enotfound|ehostunreach|enetunreach|socket hang up|getaddrinfo|bad gateway|gateway time-?out|\b50[24]\b|\b52[0-4]\b|service unavailable|unexpected eof|\beof\b|tls handshake timeout|tls:\s*(?:handshake failure|bad record mac|alert)|http2:\s*client connection lost|\b(?:GOAWAY|REFUSED_STREAM)\b|broken pipe|\bepipe\b|connection timed out|socks connect|i\/o timeout|network (?:error|is unreachable)|there was a network issue|network issue connecting|no route to host|connection reset|context deadline exceeded|temporary failure in name resolution|proxyconnect|token validation failed|validate (?:the )?token/i.test(message)

export function isTransportFailure(input: { rawErrText: string; authFailureText?: string; stderrTail?: string; stdoutHead?: string; runLogText?: string }): boolean {
  const runLogText = input.runLogText ?? ''
  if (looksLikeAuthVerificationJitter(runLogText)) return true
  return looksLikeNetworkError([input.rawErrText, input.authFailureText ?? '', input.stderrTail ?? '', (input.stdoutHead ?? '').slice(0, 4000), runLogText].filter(Boolean).join(' '))
}

export const NETWORK_RETRY_DELAYS_MS: readonly number[] = [5_000, 15_000, 30_000]
export const networkRetryDelayMs = (consecutiveFailures: number): number =>
  NETWORK_RETRY_DELAYS_MS[Math.min(Math.max(Math.trunc(consecutiveFailures) - 1, 0), NETWORK_RETRY_DELAYS_MS.length - 1)]!

export interface EgressAccount { proxyUrl?: string; enabled?: boolean }

export function accountsShareSingleEgress(accounts: readonly EgressAccount[], globalProxy?: string): boolean {
  const fallback = (globalProxy ?? '').trim(), urls = new Set<string>()
  for (const account of accounts) {
    if (account.enabled === false) continue
    urls.add((account.proxyUrl ?? '').trim() || fallback)
    if (urls.size > 1) return false
  }
  return true
}

export function looksLikeAuthVerificationJitter(agyLogText: string): boolean {
  if (!agyLogText || isAuthoritativeAuthError(agyLogText)) return false
  return /keyringAuth: timed out after|failed to fetch user info|userinfo request failed/i.test(agyLogText)
}

export const shouldMarkAuthRequired = (code: string | undefined, message: string): boolean =>
  !looksLikeNetworkError(message) && (code === 'AUTH' || isAuthoritativeAuthError(message))

export const transientRetryDelayMs = (attempt: number): number =>
  process.env.NODE_TEST_CONTEXT !== undefined ? 0 : attempt <= 1 ? 1_000 : 2_500

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const onAbort = () => { clearTimeout(timer); resolve() }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function raceAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined, message: string): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(new Error(message))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error(message))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then((val) => { signal.removeEventListener('abort', onAbort); resolve(val) }, (err) => { signal.removeEventListener('abort', onAbort); reject(err) })
  })
}
