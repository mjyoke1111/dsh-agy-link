import { looksLikeNetworkError, sleepWithAbort } from '../../common/types.ts'
import { readLogSlice } from '../../host/agy-log.ts'

export const IDENTITY_PROBE_MS = 8_000

export interface AuthEvidence { email: string | null; keyringFallback: boolean; authSeen: boolean; userinfoTransportFailure: boolean }
export type IdentityVerdict = { kind: 'ok' } | { kind: 'unknown' } | { kind: 'unproven'; message: string } | { kind: 'mismatch'; message: string }

const KEYRING_RE = /ChainedAuth:\s*authenticated via keyring/i
const AUTH_SEEN_RE = /applyAuthResult:|authenticated successfully as/i
const APPLY_EMAIL_RE = /applyAuthResult:\s*email=([^\s,;]+)/i
const AUTH_AS_RE = /authenticated successfully as\s+([^\s,;]+)/i
const USERINFO_FAIL_RE = /keyringAuth:\s*failed to fetch user info:[^\n]*/i

export function readAuthEvidenceFromLog(logFile: string | null): AuthEvidence {
  const empty: AuthEvidence = { email: null, keyringFallback: false, authSeen: false, userinfoTransportFailure: false }
  if (logFile === null) return empty
  let text = ''
  try { text = readLogSlice(logFile, 0) } catch { return empty }
  const m = APPLY_EMAIL_RE.exec(text) ?? AUTH_AS_RE.exec(text)
  const email = m?.[1]?.trim().toLowerCase() ?? ''
  const userinfoLine = USERINFO_FAIL_RE.exec(text)?.[0]
  return {
    email: email && email.includes('@') ? email : null,
    keyringFallback: KEYRING_RE.test(text),
    authSeen: AUTH_SEEN_RE.test(text),
    userinfoTransportFailure: userinfoLine !== undefined && looksLikeNetworkError(userinfoLine),
  }
}

export const readAuthEmailFromLog = (logFile: string | null): string | null => readAuthEvidenceFromLog(logFile).email

export async function awaitAuthEmail(logFile: string | null, isAlive: () => boolean, probeMs = IDENTITY_PROBE_MS): Promise<string | null> {
  return (await awaitAuthEvidence(logFile, isAlive, probeMs)).email
}

export function classifyIdentity(evidence: AuthEvidence, expected: string, expectedIsolated: boolean): IdentityVerdict {
  if (evidence.email !== null) {
    return evidence.email === expected
      ? { kind: 'ok' }
      : { kind: 'mismatch', message: `ACP identity mismatch: agy authenticated as ${evidence.email}, expected ${expected}` }
  }
  if (!evidence.keyringFallback) return { kind: 'unknown' }
  if (!expectedIsolated) return { kind: 'ok' }
  if (evidence.userinfoTransportFailure) {
    return {
      kind: 'unproven',
      message: `ACP identity unproven: agy fell back to the keyring and could not confirm ${expected}'s identity because its userinfo lookup failed on the network (EOF / timeout) — retrying instead of quarantining`,
    }
  }
  return {
    kind: 'mismatch',
    message: `ACP identity mismatch: agy authenticated from the machine-wide keyring without proving ${expected}'s identity — refusing to spend another account's quota`,
  }
}

export async function awaitAuthEvidence(logFile: string | null, isAlive: () => boolean, probeMs = IDENTITY_PROBE_MS, signal?: AbortSignal): Promise<AuthEvidence> {
  const deadline = Date.now() + probeMs
  let evidence = readAuthEvidenceFromLog(logFile)
  while (!evidence.authSeen && isAlive() && !signal?.aborted && Date.now() < deadline) {
    await sleepWithAbort(150, signal)
    evidence = readAuthEvidenceFromLog(logFile)
  }
  return evidence
}
