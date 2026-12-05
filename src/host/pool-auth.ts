import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  buildAgyCredentialDoc, buildAuthorizeUrl, exchangeCode, fetchUserEmail, generatePkce, openBrowser,
  parsePastedCode, refreshTokens, startCallbackListener, writeAgyTokenFile, type CallbackHandle,
} from './oauth.ts'
import type { ManagedAccount } from '../common/pool-types.ts'
import { macFileAuthOnly } from '../common/config.ts'
import type { AccountPoolManager } from './pool.ts'
import type { QuotaService } from './quota.ts'
import { detectSystemProxy, writeWindowsCredentialRaw } from './wincred.ts'
import { writePrimaryCredential, syncPrimaryDiskToken } from './credential-slot.ts'
import { extractRefreshToken, saveCredentialBackup } from './credential-backup.ts'
import { writeSystemKeyringRaw } from '../runtime/agy/keychain.ts'

export type PoolAuthPhase = 'idle' | 'waiting' | 'exchanging' | 'done' | 'failed'
export type PoolAuthStatusCode =
  | 'browser_manual' | 'callback_failed' | 'no_active_flow' | 'invalid_code' | 'invalid_state'
  | 'exchange_failed' | 'identity_mismatch' | 'identity_unverified' | 'primary_activated'
  | 'account_activated' | 'missing_code' | 'request_failed'
export interface PoolAuthStatus { phase: PoolAuthPhase; stagingId?: string; alias?: string; url?: string; mode?: 'auto' | 'manual'; browserOpened?: boolean; code?: PoolAuthStatusCode }
interface ActiveFlow { stagingId: string; dir: string; alias?: string; proxyUrl?: string; verifier: string; state: string; url: string; mode: 'auto' | 'manual'; listener: CallbackHandle | null; primary?: boolean; accountId?: string }
export interface PoolAuthFlowDeps {
  openBrowser?: (url: string) => Promise<boolean>; exchangeCode?: typeof exchangeCode; fetchUserEmail?: typeof fetchUserEmail; refreshTokens?: typeof refreshTokens
  onUpdate?: () => void; onIsolatedAccountCommitted?: (account: ManagedAccount) => void; onAccountReauthenticated?: (accountId: string) => void
  writeSlot?: (raw: string) => boolean; writeKeyring?: (raw: string, homeDir: string) => boolean
}

const DONE_STATUS_TTL_MS = 30_000

export class PoolAuthFlow {
  private flow: ActiveFlow | null = null
  private statusValue: PoolAuthStatus = { phase: 'idle' }
  private doneResetTimer: NodeJS.Timeout | null = null
  private readonly open: (url: string) => Promise<boolean>
  private readonly exchange: typeof exchangeCode
  private readonly userEmail: typeof fetchUserEmail
  private readonly refresh: typeof refreshTokens
  private readonly onUpdate?: () => void
  private readonly onIsolatedAccountCommitted?: (account: ManagedAccount) => void
  private readonly onAccountReauthenticated?: (accountId: string) => void
  private readonly writeSlot: (raw: string) => boolean
  private readonly writeKeyring: (raw: string, homeDir: string) => boolean

  constructor(private readonly pool: AccountPoolManager, private readonly quota: QuotaService, private readonly log: (msg: string) => void = () => {}, deps: PoolAuthFlowDeps = {}) {
    this.open = deps.openBrowser ?? openBrowser
    this.exchange = deps.exchangeCode ?? exchangeCode
    this.userEmail = deps.fetchUserEmail ?? fetchUserEmail
    this.refresh = deps.refreshTokens ?? refreshTokens
    this.onUpdate = deps.onUpdate
    this.onIsolatedAccountCommitted = deps.onIsolatedAccountCommitted
    this.onAccountReauthenticated = deps.onAccountReauthenticated
    this.writeSlot = deps.writeSlot ?? ((raw) => writeWindowsCredentialRaw(raw, 'gemini:antigravity'))
    this.writeKeyring = deps.writeKeyring ?? ((raw, dir) => writeSystemKeyringRaw(raw, dir))
  }

  status(): PoolAuthStatus { return { ...this.statusValue } }

  private setStatus(patch: Partial<PoolAuthStatus> & { phase: PoolAuthPhase }): void {
    if (this.doneResetTimer) { clearTimeout(this.doneResetTimer); this.doneResetTimer = null }
    this.statusValue = { ...this.statusValue, ...patch }
    if (patch.phase === 'done') {
      this.doneResetTimer = setTimeout(() => { if (this.statusValue.phase === 'done') this.statusValue = { phase: 'idle' } }, DONE_STATUS_TTL_MS)
      this.doneResetTimer.unref?.()
    }
  }

  private settleDone(flow: ActiveFlow | null, alias: string | undefined, code: PoolAuthStatusCode, reauthId?: string): void {
    if (flow) { this.flow = null; if (flow.listener) void flow.listener.close().catch(() => undefined) }
    this.setStatus({ phase: 'done', alias, code })
    if (reauthId) this.onAccountReauthenticated?.(reauthId)
    this.onUpdate?.()
  }

  private moveStagedToken(stagedFile: string, accountDir: string): void {
    const targetDir = join(accountDir, '.gemini', 'antigravity-cli'), targetFile = join(targetDir, 'antigravity-oauth-token')
    mkdirSync(targetDir, { recursive: true })
    renameSync(stagedFile, targetFile)
    saveCredentialBackup(targetFile)
  }

  private async startFlow(flow: Omit<ActiveFlow, 'verifier' | 'state' | 'url' | 'mode' | 'listener'>): Promise<PoolAuthStatus & { ok: boolean; dir?: string }> {
    await this.abortActive()
    const { verifier, challenge } = generatePkce(), state = randomBytes(16).toString('base64url'), url = buildAuthorizeUrl(challenge, state)
    let listener: CallbackHandle | null = startCallbackListener(), bindFailed = false
    await Promise.race([listener.result.then(() => {}, () => { bindFailed = true }), new Promise((r) => setTimeout(r, 300))])
    if (bindFailed) { await listener.close().catch(() => undefined); listener = null }
    const mode: 'auto' | 'manual' = listener ? 'auto' : 'manual', browserOpened = await this.open(url)
    const active: ActiveFlow = { ...flow, verifier, state, url, mode, listener }
    this.flow = active
    this.setStatus({ phase: 'waiting', stagingId: active.stagingId, alias: active.alias, url, mode, browserOpened, code: browserOpened ? undefined : 'browser_manual' })
    this.log(`pool auth begun (${mode} mode, browserOpened=${browserOpened}${active.primary ? ', primary' : ''})`)
    if (listener) {
      void listener.result.then(({ code, state: s }) => this.finishWithCode(code, s, active)).catch((e: unknown) => { if (this.flow?.listener === listener) this.fail('callback_failed', e) })
    }
    return { ok: true, ...this.statusValue, dir: active.dir }
  }

  async begin(alias?: string, proxyUrl?: string): Promise<PoolAuthStatus & { ok: boolean; dir?: string }> {
    const s = this.pool.createStagingSlot()
    return this.startFlow({ stagingId: s.id, dir: s.dir, alias, proxyUrl: proxyUrl || detectSystemProxy() })
  }

  async beginPrimary(proxyUrl?: string): Promise<PoolAuthStatus & { ok: boolean; dir?: string }> {
    if (macFileAuthOnly()) return { ok: false, phase: 'failed', code: 'request_failed' }
    return this.startFlow({ stagingId: 'acc_primary', dir: homedir(), primary: true, proxyUrl: proxyUrl || detectSystemProxy() })
  }

  async beginAccount(accountId: string, proxyUrl?: string): Promise<PoolAuthStatus & { ok: boolean; dir?: string }> {
    const acc = this.pool.getAccount(accountId)
    if (!acc || !acc.dir || acc.systemHome) return { ok: false, phase: 'failed', code: 'request_failed' }
    const s = this.pool.createStagingSlot()
    return this.startFlow({ stagingId: s.id, dir: s.dir, accountId, alias: acc.alias, proxyUrl: acc.proxyUrl || proxyUrl || detectSystemProxy() })
  }

  async importRefreshToken(tokenInput: string, alias?: string, proxyUrl?: string): Promise<{ ok: boolean; account?: ManagedAccount; isNew?: boolean; email?: string; error?: string; code?: PoolAuthStatusCode }> {
    const refreshToken = extractRefreshToken(tokenInput)
    if (!refreshToken) return { ok: false, error: 'Invalid refresh token or token JSON format', code: 'invalid_code' }
    await this.abortActive()
    this.setStatus({ phase: 'exchanging' })
    try {
      const tokens = await this.refresh(refreshToken, proxyUrl)
      if (!tokens?.access_token) { this.fail('exchange_failed', new Error('Token endpoint did not return an access token')); return { ok: false, error: 'Failed to exchange refresh token', code: 'exchange_failed' } }
      const email = await this.userEmail(tokens.access_token, proxyUrl), norm = email?.toLowerCase()
      const existing = norm ? this.pool.getAccounts().find((a) => a.email?.toLowerCase() === norm) : undefined
      if (existing) {
        if (existing.dir && !existing.systemHome) saveCredentialBackup(writeAgyTokenFile(existing.dir, tokens))
        else if (process.platform === 'win32') {
          try { const doc = buildAgyCredentialDoc(tokens); this.writeSlot(doc); writePrimaryCredential({ raw: doc, email, savedAt: Date.now() }, this.pool.dir); syncPrimaryDiskToken(doc, { baseDir: this.pool.dir, respectExternalSignIn: false, log: this.log }) } catch {}
        } else if (process.env.NODE_TEST_CONTEXT === undefined) {
          try { const home = homedir(), pf = writeAgyTokenFile(home, tokens); saveCredentialBackup(pf); if (!macFileAuthOnly()) this.writeKeyring(readFileSync(pf, 'utf8'), home) } catch {}
        }
        if (alias?.trim()) this.pool.setAccountAlias(existing.id, alias.trim())
        if (proxyUrl?.trim()) this.pool.setAccountProxy(existing.id, proxyUrl.trim())
        this.pool.clearAuthRequired(existing.id, true)
        this.pool.clearCooldown(existing.id, undefined, true)
        this.pool.updateAccountQuotas(existing.id, existing.quotas ?? {}, email)
        void this.quota.refreshAccountQuota(existing).catch(() => undefined)
        this.log(`imported refresh token for existing account ${existing.id}${email ? ` <${email}>` : ''}`)
        this.settleDone(null, existing.alias || email, 'account_activated', existing.id)
        return { ok: true, account: existing, isNew: false, email }
      }
      const s = this.pool.createStagingSlot()
      writeAgyTokenFile(s.dir, tokens)
      const acc = this.pool.commitStagingAccount(s.id, s.dir, alias, email, proxyUrl)
      saveCredentialBackup(join(acc.dir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'))
      this.onIsolatedAccountCommitted?.(acc)
      void this.quota.refreshAccountQuota(acc).catch(() => undefined)
      this.log(`imported refresh token as new account ${acc.id}${email ? ` <${email}>` : ''}`)
      this.settleDone(null, acc.alias || email, 'account_activated')
      return { ok: true, account: acc, isNew: true, email }
    } catch (e) {
      this.fail('exchange_failed', e)
      return { ok: false, error: e instanceof Error ? e.message : String(e), code: 'exchange_failed' }
    }
  }

  async submitCode(input: string): Promise<PoolAuthStatus & { ok: boolean }> {
    const flow = this.flow
    if (!flow || this.statusValue.phase !== 'waiting') return { ok: false, phase: this.statusValue.phase, code: 'no_active_flow' }
    const parsed = parsePastedCode(input)
    if (!parsed) return { ok: false, phase: 'waiting', code: 'invalid_code' }
    if (parsed.state && parsed.state !== flow.state) return { ok: false, phase: 'waiting', code: 'invalid_state' }
    await this.finishWithCode(parsed.code, parsed.state ?? flow.state, flow)
    const after = this.status()
    return { ...after, ok: after.phase === 'done' }
  }

  private async finishWithCode(code: string, returnedState: string, owner?: ActiveFlow): Promise<void> {
    const flow = this.flow
    if (!flow || this.statusValue.phase !== 'waiting' || (owner !== undefined && owner !== flow)) return
    if (returnedState !== flow.state) { this.fail('invalid_state'); return }
    this.setStatus({ phase: 'exchanging' })
    try {
      const tokens = await this.exchange(code, flow.verifier, flow.proxyUrl)
      if (this.flow !== flow) return
      if (flow.accountId) {
        const email = await this.userEmail(tokens.access_token, flow.proxyUrl)
        if (this.flow !== flow) return
        const acc = this.pool.getAccount(flow.accountId)
        if (!acc || !acc.dir || acc.systemHome || !email || !tokens.refresh_token) { this.fail('identity_unverified'); return }
        const norm = email.toLowerCase()
        if ((acc.email && acc.email.toLowerCase() !== norm) || this.pool.getAccounts().some((o) => o.id !== acc.id && o.email?.toLowerCase() === norm)) { this.fail('identity_mismatch'); return }
        this.moveStagedToken(writeAgyTokenFile(flow.dir, tokens), acc.dir)
        this.pool.updateAccountQuotas(acc.id, {}, email)
        this.pool.clearAuthRequired(acc.id, true)
        this.pool.clearCooldown(acc.id, undefined, true)
        this.pool.cleanupStagingSlot(flow.dir)
        void this.quota.refreshAccountQuota(acc, true).catch(() => undefined)
        this.settleDone(flow, acc.alias, 'account_activated', acc.id)
        return
      }
      const tokenFile = writeAgyTokenFile(flow.dir, tokens)
      if (flow.primary) {
        saveCredentialBackup(tokenFile)
        try { const raw = readFileSync(tokenFile, 'utf8'); if (process.platform === 'win32') this.writeSlot(raw); else this.writeKeyring(raw, flow.dir) } catch {}
      }
      const email = await this.userEmail(tokens.access_token, flow.proxyUrl)
      if (this.flow !== flow) return
      if (flow.primary) {
        if (process.platform === 'win32') try { writePrimaryCredential({ raw: readFileSync(tokenFile, 'utf8'), email, savedAt: Date.now() }, this.pool.dir) } catch {}
        const primary = this.pool.ensurePrimaryAccount(flow.proxyUrl)
        if (flow.proxyUrl && !primary.proxyUrl) this.pool.setAccountProxy(primary.id, flow.proxyUrl)
        const emailChanged = Boolean(email && primary.email && primary.email.toLowerCase() !== email.toLowerCase())
        if (emailChanged && email) this.pool.resetAccountIdentity(primary.id, email, true)
        this.pool.clearAuthRequired(primary.id, true)
        this.pool.clearCooldown(primary.id, undefined, true)
        this.pool.updateAccountQuotas(primary.id, emailChanged ? {} : primary.quotas, email)
        void this.quota.refreshAccountQuota(primary, true).catch(() => undefined)
        this.log(`primary account signed in${email ? ` <${email}>` : ''}`)
        this.settleDone(flow, email, 'primary_activated', primary.id)
        return
      }
      const norm = email?.toLowerCase(), dup = norm ? this.pool.getAccounts().find((a) => !a.systemHome && Boolean(a.dir) && a.email?.toLowerCase() === norm) : undefined
      if (dup) {
        this.moveStagedToken(tokenFile, dup.dir)
        if (flow.alias?.trim()) this.pool.setAccountAlias(dup.id, flow.alias.trim())
        if (flow.proxyUrl?.trim()) this.pool.setAccountProxy(dup.id, flow.proxyUrl.trim())
        this.pool.clearAuthRequired(dup.id, true)
        this.pool.clearCooldown(dup.id, undefined, true)
        this.pool.updateAccountQuotas(dup.id, dup.quotas ?? {}, email)
        this.pool.cleanupStagingSlot(flow.dir)
        void this.quota.refreshAccountQuota(dup, true).catch(() => undefined)
        this.log(`pool auth refreshed existing account ${dup.id}${email ? ` <${email}>` : ''} (deduplicated)`)
        this.settleDone(flow, dup.alias || email, 'account_activated', dup.id)
        return
      }
      const acc = this.pool.commitStagingAccount(flow.stagingId, flow.dir, flow.alias, email, flow.proxyUrl)
      saveCredentialBackup(join(acc.dir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'))
      this.onIsolatedAccountCommitted?.(acc)
      this.log(`pool auth committed account ${acc.id}${email ? ` <${email}>` : ''}`)
      void this.quota.refreshAccountQuota(acc, true).catch(() => undefined)
      this.settleDone(flow, acc.alias, 'account_activated')
    } catch (e) { if (this.flow === flow) this.fail('exchange_failed', e) }
  }

  private fail(code: PoolAuthStatusCode, detail?: unknown): void {
    const flow = this.flow
    this.log(`pool auth failed [${code}]${detail ? `: ${detail instanceof Error ? detail.message : String(detail)}` : ''}`)
    if (flow) { if (flow.listener) void flow.listener.close().catch(() => undefined); if (!flow.primary) this.pool.cleanupStagingSlot(flow.dir); this.flow = null }
    this.setStatus({ phase: 'failed', code })
  }

  async cancel(): Promise<PoolAuthStatus & { ok: boolean }> {
    await this.abortActive()
    this.setStatus({ phase: 'idle' })
    return { ok: true, phase: 'idle' }
  }

  private async abortActive(): Promise<void> {
    const flow = this.flow
    if (!flow) return
    this.flow = null
    if (flow.listener) await flow.listener.close().catch(() => undefined)
    if (!flow.primary) this.pool.cleanupStagingSlot(flow.dir)
  }
}
