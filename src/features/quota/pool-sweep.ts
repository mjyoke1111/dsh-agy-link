import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { readTextCached, statSafe } from '../../common/fast-io.ts'
import { authReverifyDelayMs, isTerminalAuthError, needsAuthReverify, shouldPollAccount, type ManagedAccount } from '../../common/pool-types.ts'
import { QUOTA_FORCE_CONCURRENCY } from '../../common/timeouts.ts'
import { staggerJitterMs } from '../../domain/quota/identity.ts'
import { sweepAccountsByEgress } from './sweep.ts'

export interface PoolSweepPool {
  readonly dir: string
  getAccounts(): readonly ManagedAccount[]
  getAccount(id: string): ManagedAccount | undefined
  healAuthFlagsFromQuota(): string[]
  noteAuthReverifyAttempt(id: string): void
  resetAccountIdentity(id: string, email: string): void
}

export interface PoolSweepDeps {
  pool: PoolSweepPool
  refreshAccountQuota(account: ManagedAccount, force: boolean): Promise<unknown>
  proxyOf(account: ManagedAccount): string | undefined
  detectEmailFromLogs(home: string): string | undefined
  readStoredPrimaryEmail(): string | undefined
  systemHome(): string
  forceStaggerMs?: () => number
  forceConcurrency?: () => number
  now?: () => number
  onSweepStart?: (accounts: readonly ManagedAccount[]) => void
  onAccountDone?: (account: ManagedAccount) => void
}

const LOG_EMAIL_RE = /(?:authenticated successfully as|applyAuthResult:\s*email=|"email"\s*:\s*"|User:\s*)\s*([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi

export function detectEmailFromAgyLogs(homeDir: string): string | undefined {
  const logDir = join(homeDir, '.gemini', 'antigravity-cli', 'log')
  if (!statSafe(logDir)?.isDirectory()) return undefined
  try {
    const files = readdirSync(logDir)
      .filter((f) => f.startsWith('cli-') && f.endsWith('.log'))
      .map((name) => ({ name, time: statSafe(join(logDir, name))?.mtimeMs ?? 0 }))
      .sort((a, b) => b.time - a.time)
      .slice(0, 5)
    for (const file of files) {
      const content = readTextCached(join(logDir, file.name))
      if (!content) continue
      LOG_EMAIL_RE.lastIndex = 0
      let last: string | undefined
      for (let m = LOG_EMAIL_RE.exec(content); m !== null; m = LOG_EMAIL_RE.exec(content)) if (m[1]) last = m[1]
      if (last) return last
    }
  } catch {}
  return undefined
}

export async function sweepPoolQuotas(deps: PoolSweepDeps, force = false): Promise<void> {
  let accounts = deps.pool.getAccounts()
  if (!force) {
    const now = deps.now?.() ?? Date.now()
    for (const acc of accounts) {
      const flagged = acc.authRequired || Object.values(acc.cooldowns ?? {}).some((cd) => cd && cd.cooldownUntil > now)
      if (!acc.systemHome || !flagged) continue
      const home = acc.systemHome || !acc.dir ? deps.systemHome() : acc.dir
      let detected = process.platform === 'win32' ? deps.readStoredPrimaryEmail() : undefined
      if (!detected) {
        const fromLogs = deps.detectEmailFromLogs(home)
        const siblings = new Set(deps.pool.getAccounts().filter((a) => a.id !== acc.id && a.email).map((a) => a.email!))
        if (fromLogs && !siblings.has(fromLogs)) detected = fromLogs
      }
      if (detected && detected !== acc.email) deps.pool.resetAccountIdentity(acc.id, detected)
    }
    accounts = accounts.filter((acc) => shouldPollAccount(acc) || needsAuthReverify(acc))
    for (let i = 0; i < accounts.length; i++) {
      await deps.refreshAccountQuota(accounts[i]!, false).catch(() => null)
      if (i < accounts.length - 1) await new Promise((r) => setTimeout(r, staggerJitterMs()))
    }
    deps.pool.healAuthFlagsFromQuota()
    return
  }
  accounts = accounts.filter((acc) => acc.enabled && !isTerminalAuthError(acc.authError))
  const nextForceGapMs = () => deps.forceStaggerMs?.() ?? (process.env.NODE_TEST_CONTEXT !== undefined ? 0 : 400 + Math.floor(Math.random() * 450))
  const concurrency = Math.max(1, Math.floor(deps.forceConcurrency?.() ?? QUOTA_FORCE_CONCURRENCY))
  deps.onSweepStart?.(accounts)
  try {
    await sweepAccountsByEgress(accounts, {
      egressOf: (acc) => deps.proxyOf(acc) || '__direct__',
      run: async (acc) => { try { await deps.refreshAccountQuota(acc, force).catch(() => null) } finally { deps.onAccountDone?.(acc) } },
      staggerMs: nextForceGapMs,
      concurrency,
    })
  } finally {
    for (const acc of accounts) deps.onAccountDone?.(acc)
  }
  deps.pool.healAuthFlagsFromQuota()
}

export async function reverifyFlaggedAccounts(deps: PoolSweepDeps): Promise<void> {
  deps.pool.healAuthFlagsFromQuota()
  const now = deps.now?.() ?? Date.now()
  const targets = deps.pool.getAccounts().filter((acc) => needsAuthReverify(acc, now, authReverifyDelayMs(acc.authReverifyAttempts ?? 0)))
  for (let i = 0; i < targets.length; i++) {
    const acc = targets[i]!
    await deps.refreshAccountQuota(acc, false).catch(() => null)
    if (deps.pool.getAccount(acc.id)?.authRequired) deps.pool.noteAuthReverifyAttempt(acc.id)
    if (i < targets.length - 1) await new Promise((r) => setTimeout(r, staggerJitterMs()))
  }
}
