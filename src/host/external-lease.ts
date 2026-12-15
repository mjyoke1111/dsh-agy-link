// External credential leases letting outside agy runners participate in slot coordination.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { writeFileAtomicSync } from '../common/atomic-write.ts'
import { clearFastIoCaches, statSafe } from '../common/fast-io.ts'
import type { PluginConfig } from '../common/types.ts'
import { modelFamilyOf, type ManagedAccount, type ModelFamily } from '../common/pool-types.ts'
import { isAccountCriticalAuth } from '../common/quota-bench.ts'
import { ensureLoopbackNoProxy, foldProxyEnvCase, isolatedHomeEnv, proxyEnvFor, supportsSshIsolation, withAgyQuietEnv } from '../runtime/agy/env.ts'
import { AbortedWaitError, SlotUnavailableError, WaitTimeoutError, acquireCredentialSlot, type SlotLease } from './credential-slot.ts'
import type { AccountPoolManager } from './pool.ts'
import { settleRunFailure, settleSlotUnavailable } from './run-settlement.ts'
import { ensureIsolatedKeychain } from './runner.ts'
import { detectSystemProxy } from './wincred.ts'

export const LEASE_DEFAULT_TTL_MS = 120_000, LEASE_MIN_TTL_MS = 15_000, LEASE_MAX_TTL_MS = 600_000
export const LEASE_MAX_WAIT_MS = 3_600_000, LEASE_SWEEP_INTERVAL_MS = 5_000, LEASE_MAX_HOLDER_LEN = 200
export const LEASE_MAX_ERROR_BYTES = 8 * 1024, LINK_ENDPOINT_FILE = '.link-endpoint.json'

export type LeaseOutcome = 'success' | 'quota' | 'tos' | 'model_unsupported' | 'eligibility' | 'auth' | 'other' | 'none'
export interface LeaseAcquireRequest { holder: string; model?: string; accountId?: string; accountDir?: string; ttlMs?: number; waitMs?: number }
export interface LeaseAccountView { id: string; email: string; alias: string; primary: boolean; isolated: boolean; home: string; proxyUrl: string }
export interface LeaseGrant { ok: true; leaseId: string; ttlMs: number; expiresAt: number; slot: boolean; env: Record<string, string>; account: LeaseAccountView }
export interface LeaseFailure { ok: false; status: number; code: string; error: string; retryAfterMs?: number }
export interface LeaseReleaseRequest { ok?: boolean; error?: string; model?: string }
export interface LeaseSummary { leaseId: string; holder: string; accountId: string; email: string; acquiredAt: number; expiresAt: number; slot: boolean }
export interface LinkEndpoint { url: string; pid: number; startedAt: number; token: string }
type AcquireSlotFn = typeof acquireCredentialSlot
export interface LeaseRegistryDeps {
  pool: AccountPoolManager; getConfig: () => PluginConfig; log: (msg: string) => void
  agyVersion: () => Promise<string | null>; prepareIsolatedToken: (account: ManagedAccount) => Promise<boolean>
  acquireSlot?: AcquireSlotFn; now?: () => number
}
interface LeaseEntry { leaseId: string; holder: string; account: ManagedAccount; model: string | undefined; ttlMs: number; acquiredAt: number; expiresAt: number; slot: SlotLease | undefined }

const BEARER_RE = /^Bearer[ \t]+(\S+)[ \t]*$/i, REPLACEMENT_TAIL_RE = /\uFFFD+$/
const SETTLED_OUTCOMES = new Set<LeaseOutcome>(['tos', 'quota', 'model_unsupported', 'eligibility', 'auth'])
const defaultAcquireSlot: AcquireSlotFn = (account, pool, options) =>
  process.env.NODE_TEST_CONTEXT !== undefined ? Promise.resolve(undefined) : acquireCredentialSlot(account, pool, options)
const fail = (status: number, code: string, error: string): LeaseFailure => ({ ok: false, status, code, error })
const notFound = (): LeaseFailure => fail(404, 'lease_not_found', 'unknown or expired lease')
const isPrimary = (a: ManagedAccount): boolean => Boolean(a.systemHome) || !a.dir
const leaseHome = (a: ManagedAccount): string => (isPrimary(a) ? homedir() : a.dir)
const samePath = (a: string, b: string): boolean => { const na = resolve(a), nb = resolve(b); return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb }

export const sanitizeHolder = (holder: string): string => JSON.stringify(holder)
export const clampLeaseTtl = (ttlMs: number | undefined): number => ttlMs === undefined ? LEASE_DEFAULT_TTL_MS : Math.min(LEASE_MAX_TTL_MS, Math.max(LEASE_MIN_TTL_MS, Math.round(ttlMs)))
export const defaultLeaseWaitMs = (cfg: PluginConfig): number => (cfg.dispatchTimeoutMinutes > 0 ? cfg.dispatchTimeoutMinutes * 60_000 : 60_000)

export function leaseAgyEnv(account: ManagedAccount, proxyUrl: string, platform: string = process.platform): Record<string, string> {
  const env: NodeJS.ProcessEnv = isPrimary(account) ? {} : { ...isolatedHomeEnv(account.dir) }
  Object.assign(env, proxyEnvFor(proxyUrl)); ensureLoopbackNoProxy(env); foldProxyEnvCase(env, platform)
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(withAgyQuietEnv(env))) if (typeof v === 'string') out[k] = v
  return out
}

const truncateUtf8 = (text: string, maxBytes: number): string => {
  const buf = Buffer.from(text, 'utf8')
  return buf.length <= maxBytes ? text : buf.subarray(0, maxBytes).toString('utf8').replace(REPLACEMENT_TAIL_RE, '')
}

export class ExternalLeaseRegistry {
  private readonly leases = new Map<string, LeaseEntry>()
  private readonly acquireSlot: AcquireSlotFn
  private readonly now: () => number
  private readonly abort = new AbortController()
  private readonly sweeper: ReturnType<typeof setInterval>
  private disposed = false

  constructor(private readonly deps: LeaseRegistryDeps) {
    this.acquireSlot = deps.acquireSlot ?? defaultAcquireSlot
    this.now = deps.now ?? Date.now
    this.sweeper = setInterval(() => this.sweep(), LEASE_SWEEP_INTERVAL_MS)
    this.sweeper.unref?.()
  }

  async acquire(req: LeaseAcquireRequest): Promise<LeaseGrant | LeaseFailure> {
    if (this.disposed) return fail(503, 'shutting_down', 'the lease service is shutting down')
    const { pool } = this.deps, cfg = this.deps.getConfig(), model = req.model?.trim() || undefined, family = modelFamilyOf(model ?? 'gemini')
    const opts = { holder: req.holder, model, family, ttlMs: clampLeaseTtl(req.ttlMs), deadline: this.now() + Math.min(LEASE_MAX_WAIT_MS, req.waitMs ?? defaultLeaseWaitMs(cfg)) }
    const pinId = req.accountId?.trim(), pinDir = req.accountDir?.trim()
    if (pinId || pinDir) {
      const account = pinId ? pool.getAccount(pinId) : pool.getAccounts().find((a) => samePath(leaseHome(a), pinDir!))
      if (!account) return fail(404, 'account_not_found', 'no pool account matches ' + (pinId ? 'accountId' : 'accountDir'))
      if (!account.enabled || isAccountCriticalAuth(account)) return fail(409, 'account_unavailable', `account ${account.id} is ${account.enabled ? 'waiting for re-login' : 'disabled'}`)
      const taken = await this.take(account, opts)
      return taken.kind === 'unavailable' ? fail(409, 'account_unavailable', taken.error) : taken.result
    }
    const tried = new Set<string>()
    let lastError = ''
    for (;;) {
      const account = pool.selectAccount(family, model)
      if (!account || tried.has(account.id)) break
      tried.add(account.id)
      const taken = await this.take(account, opts)
      if (taken.kind === 'done') return taken.result
      lastError = taken.error
    }
    const retryAfterMs = pool.getEarliestAvailableCountdown?.(family) ?? pool.getEarliestResetCountdown(family)
    return { ...fail(503, 'no_account', lastError || 'no Antigravity account is currently selectable for ' + family), ...(retryAfterMs !== null && retryAfterMs > 0 ? { retryAfterMs } : {}) }
  }

  renew(leaseId: string, ttlMs?: number): { ok: true; expiresAt: number } | LeaseFailure {
    const entry = this.leases.get(leaseId)
    if (!entry) return notFound()
    if (entry.expiresAt <= this.now()) { this.drop(entry, 'expired before renew'); return notFound() }
    if (ttlMs !== undefined) entry.ttlMs = clampLeaseTtl(ttlMs)
    return { ok: true, expiresAt: (entry.expiresAt = this.now() + entry.ttlMs) }
  }

  release(leaseId: string, report: LeaseReleaseRequest = {}): { ok: true; outcome: LeaseOutcome } | LeaseFailure {
    const entry = this.leases.get(leaseId)
    if (!entry) return notFound()
    this.drop(entry)
    return { ok: true, outcome: this.settle(entry, report) }
  }

  list(): LeaseSummary[] {
    const out: LeaseSummary[] = []
    for (const e of this.leases.values()) out.push({ leaseId: e.leaseId, holder: e.holder, accountId: e.account.id, email: e.account.email ?? '', acquiredAt: e.acquiredAt, expiresAt: e.expiresAt, slot: e.slot !== undefined })
    return out
  }

  sweep(): number {
    const now = this.now()
    let n = 0
    for (const entry of this.leases.values()) if (entry.expiresAt <= now) { this.drop(entry, 'expired'); n++ }
    return n
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true; clearInterval(this.sweeper); this.abort.abort()
    for (const entry of this.leases.values()) this.drop(entry, 'plugin disposed')
  }

  private async take(
    account: ManagedAccount, opts: { holder: string; model: string | undefined; family: ModelFamily; ttlMs: number; deadline: number },
  ): Promise<{ kind: 'done'; result: LeaseGrant | LeaseFailure } | { kind: 'unavailable'; error: string }> {
    const { pool, log } = this.deps, cfg = this.deps.getConfig(), waitMs = opts.deadline - this.now()
    if (waitMs <= 0) return { kind: 'done', result: fail(504, 'slot_timeout', 'timed out waiting for the agy credential slot') }
    const proxyUrl = account.proxyUrl || cfg.proxyUrl || detectSystemProxy() || ''
    const sshIsolated = !isPrimary(account) && supportsSshIsolation(await this.deps.agyVersion().catch(() => null))
    let slot: SlotLease | undefined
    if (sshIsolated) {
      if (!(await this.deps.prepareIsolatedToken(account).catch(() => false))) return { kind: 'unavailable', error: `account ${account.id}: its token could not be refreshed into the CLI safety window` }
    } else {
      try {
        slot = await this.acquireSlot(account, pool, {
          baseDir: pool.dir, ...(proxyUrl ? { proxyUrl } : {}), log,
          signal: this.abort.signal, dispatchTimeoutMs: waitMs, parallel: cfg.parallelSameAccount, respectExternalSignIn: cfg.respectExternalSignIn,
        })
      } catch (e) {
        if (e instanceof SlotUnavailableError) { settleSlotUnavailable(pool, account, opts.family, opts.model, e); return { kind: 'unavailable', error: e.message } }
        if (e instanceof WaitTimeoutError) return { kind: 'done', result: fail(504, 'slot_timeout', 'timed out waiting for the agy credential slot') }
        if (e instanceof AbortedWaitError) return { kind: 'done', result: fail(503, 'shutting_down', 'the lease service is shutting down') }
        return { kind: 'done', result: fail(502, 'slot_error', e instanceof Error ? e.message : String(e)) }
      }
    }
    if (this.disposed) { slot?.release(); return { kind: 'done', result: fail(503, 'shutting_down', 'the lease service is shutting down') } }
    if (account.dir) ensureIsolatedKeychain(account.dir)
    const acquiredAt = this.now()
    const entry: LeaseEntry = { leaseId: randomBytes(16).toString('hex'), holder: opts.holder, account, model: opts.model, ttlMs: opts.ttlMs, acquiredAt, expiresAt: acquiredAt + opts.ttlMs, slot }
    this.leases.set(entry.leaseId, entry)
    log(`[agy-link] external lease ${entry.leaseId.slice(0, 8)} granted to ${sanitizeHolder(opts.holder)} on account ${account.id}${slot ? ' (slot)' : ''}`)
    return {
      kind: 'done',
      result: {
        ok: true, leaseId: entry.leaseId, ttlMs: entry.ttlMs, expiresAt: entry.expiresAt, slot: slot !== undefined, env: leaseAgyEnv(account, proxyUrl),
        account: { id: account.id, email: account.email ?? '', alias: account.alias, primary: isPrimary(account), isolated: !isPrimary(account), home: leaseHome(account), proxyUrl },
      },
    }
  }

  private drop(entry: LeaseEntry, reason?: string): void {
    if (!this.leases.delete(entry.leaseId)) return
    try { entry.slot?.release() } finally { if (reason !== undefined) this.deps.log(`[agy-link] external lease ${entry.leaseId.slice(0, 8)} of ${sanitizeHolder(entry.holder)} released: ${reason}`) }
  }

  private settle(entry: LeaseEntry, report: LeaseReleaseRequest): LeaseOutcome {
    if (report.ok === undefined) return 'none'
    const { pool } = this.deps, model = report.model?.trim() || entry.model, family = modelFamilyOf(model ?? 'gemini')
    if (report.ok) { pool.recordSuccess(entry.account.id, family); return 'success' }
    const error = truncateUtf8(report.error ?? '', LEASE_MAX_ERROR_BYTES).trim()
    const failure = settleRunFailure(pool, entry.account, family, model, { rawErr: error, resultText: '', resultOk: false, ...(error ? { resultError: error } : {}), text: '' })
    return failure?.kind && SETTLED_OUTCOMES.has(failure.kind as LeaseOutcome) ? (failure.kind as LeaseOutcome) : 'other'
  }
}

export const linkEndpointPath = (poolDir: string): string => join(poolDir, LINK_ENDPOINT_FILE)
export const newLeaseToken = (): string => randomBytes(32).toString('hex')

export function hasLeaseBearer(header: unknown, token: string): boolean {
  const m = typeof header === 'string' && token ? BEARER_RE.exec(header) : null
  if (!m) return false
  const given = Buffer.from(m[1]!), expected = Buffer.from(token)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

export function writeLinkEndpoint(poolDir: string, port: number, token: string, now = Date.now()): LinkEndpoint {
  const endpoint: LinkEndpoint = { url: `http://127.0.0.1:${port}/plugins/agy-link`, pid: process.pid, startedAt: now, token }
  const file = linkEndpointPath(poolDir)
  writeFileAtomicSync(file, JSON.stringify(endpoint) + '\n', 0o600); clearFastIoCaches()
  if (process.platform !== 'win32' && typeof process.getuid === 'function') {
    const st = statSafe(file)
    if (!st || st.uid !== process.getuid() || (st.mode & 0o077) !== 0) { rmSync(file, { force: true }); clearFastIoCaches(); throw new Error('lease discovery file is not private to this user: ' + file) }
  }
  return endpoint
}

export function removeLinkEndpoint(poolDir: string, endpoint: LinkEndpoint): boolean {
  const file = linkEndpointPath(poolDir)
  let current: Partial<LinkEndpoint> | null = null
  try { const parsed: unknown = JSON.parse(readFileSync(file, 'utf8')); if (parsed && typeof parsed === 'object') current = parsed as Partial<LinkEndpoint> } catch { return false }
  if (!current || current.pid !== endpoint.pid || current.url !== endpoint.url) return false
  try { rmSync(file, { force: true }); clearFastIoCaches(); return true } catch { return false }
}
