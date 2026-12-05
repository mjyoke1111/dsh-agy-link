// In-GUI Google OAuth helper driving a no-TTY agy probe process (no token file I/O).
import { extractAuthUrl, looksLikeAuthFailure } from '../common/types.ts'
import { consoleOutputEncoding, makeLineDecoder } from '../runtime/agy/console.ts'
import { openBrowser } from './oauth.ts'
import { ensureIsolatedKeychain, isolatedHomeEnv, probeProcess, proxyEnvFor, startAgyProcess, type RunningProcess } from './runner.ts'
import { detectSystemProxy } from './wincred.ts'

export type AuthPhase = 'idle' | 'pending' | 'submitting' | 'ok' | 'failed' | 'signed-out'
export interface AuthStatus { phase: AuthPhase; accountId?: string; url?: string; qrDataUrl?: string; startedAt?: number; expiresAt?: number; message?: string }

const URL_WAIT_MS = 20_000, CODE_SETTLE_MS = 90_000

export class AuthHelper {
  private state: AuthStatus = { phase: 'idle' }
  private probe: RunningProcess | null = null
  private capturedUrl: string | null = null
  private urlWaiter: ((url: string | null) => void) | null = null
  private urlTimer: NodeJS.Timeout | null = null
  private activeHomeDir: string | null = null
  private activeAccountId: string | null = null
  private beginSeq = 0
  private signedInCache: { value: boolean | null; at: number } | null = null
  private signedInFlight: Promise<boolean | null> | null = null

  constructor(private readonly bin: () => string | null, private readonly preemptAutoUpdate: () => boolean = () => true) {}
  status(): AuthStatus { return { ...this.state } }

  async probeSignedIn(force = false, homeDir?: string): Promise<boolean | null> {
    if (this.state.phase === 'pending' || this.state.phase === 'submitting') return null
    if (this.state.phase === 'ok' && !homeDir) return true
    if (!force && !homeDir && this.signedInCache && Date.now() - this.signedInCache.at < 60_000) return this.signedInCache.value
    if (this.signedInFlight && !homeDir) return this.signedInFlight
    const bin = this.bin()
    if (!bin) return null
    const runner = async () => {
      let value: boolean | null = null
      try {
        const out = await probeProcess(bin, ['models'], 15_000, undefined, homeDir ? { ...process.env, HOME: homeDir } : process.env, this.preemptAutoUpdate())
        if (out.code === 0 && !looksLikeAuthFailure(out.stdout)) value = true
        else if (out.code !== 0 && looksLikeAuthFailure(out.stderrTail + '\n' + out.stdout.slice(0, 2000))) value = false
      } catch { value = null }
      if (!homeDir) { this.signedInCache = { value, at: Date.now() }; this.signedInFlight = null }
      return value
    }
    return homeDir ? runner() : (this.signedInFlight = runner())
  }

  async resolvedStatus(): Promise<AuthStatus> {
    const st = this.status()
    if (st.phase !== 'idle') return st
    const signedIn = await this.probeSignedIn()
    return signedIn === true ? { phase: 'ok', message: 'signed in (probed via agy models)' }
      : signedIn === false ? { phase: 'signed-out', message: 'agy is not signed in — run /agy auth' } : st
  }

  private acceptUrl(text: string, owner?: RunningProcess): void {
    if (this.capturedUrl || (owner && this.probe !== owner)) return
    const url = extractAuthUrl(text)
    if (!url) return
    this.capturedUrl = url; this.urlWaiter?.(url); this.urlWaiter = null
    if (this.urlTimer) { clearTimeout(this.urlTimer); this.urlTimer = null }
  }

  private startProbe(homeDir?: string, proxyUrl?: string): RunningProcess | null {
    const bin = this.bin()
    if (!bin) return null
    this.cancel(); this.capturedUrl = null
    if (homeDir) ensureIsolatedKeychain(homeDir)
    const proc = startAgyProcess({
      bin, args: ['-p', 'ping', '--output-format', 'stream-json', '--print-timeout', '4m'],
      timeoutMs: 5 * 60_000, keepStdin: true, stderrKeepalive: true, preemptAutoUpdate: this.preemptAutoUpdate(),
      env: { ...process.env, ...(homeDir ? isolatedHomeEnv(homeDir) : {}), ...proxyEnvFor(proxyUrl || detectSystemProxy()) },
      onLine: (line) => this.acceptUrl(line),
    })
    const dec = makeLineDecoder(consoleOutputEncoding())
    proc.child.stderr?.on('data', (chunk: Buffer) => { if (!this.capturedUrl) this.acceptUrl(dec.push(chunk), proc) })
    proc.child.stderr?.once('end', () => this.acceptUrl(dec.flush(), proc))
    return (this.probe = proc)
  }

  async begin(homeDir?: string, accountId?: string, proxyUrl?: string): Promise<AuthStatus> {
    const seq = ++this.beginSeq
    this.activeHomeDir = homeDir || null; this.activeAccountId = accountId || null
    const proc = this.startProbe(homeDir, proxyUrl)
    if (!proc) { this.state = { phase: 'failed', accountId: this.activeAccountId || undefined, message: 'agy binary not found' }; return this.status() }
    const startedAt = Date.now()
    this.state = { phase: 'pending', accountId: this.activeAccountId || undefined, startedAt, expiresAt: startedAt + 120_000 }
    const url = await new Promise<string | null>((resolve) => {
      this.urlWaiter = resolve
      this.urlTimer = setTimeout(() => { this.urlWaiter = null; resolve(null) }, URL_WAIT_MS)
    })
    if (seq !== this.beginSeq) return this.status()
    if (this.urlTimer) { clearTimeout(this.urlTimer); this.urlTimer = null }
    if (!url) {
      this.state = { phase: 'ok', accountId: this.activeAccountId || undefined, startedAt, message: 'no login URL produced — already authenticated?' }
      this.cancel(); return this.status()
    }
    void openBrowser(url)
    let qrDataUrl: string | undefined
    try {
      const qrcode = (await import('qrcode')) as unknown as { toDataURL: (t: string, o?: { width?: number; margin?: number }) => Promise<string> }
      qrDataUrl = await qrcode.toDataURL(url, { width: 220, margin: 1 })
    } catch { /* ignore */ }
    if (seq !== this.beginSeq) return this.status()
    this.state = { phase: 'pending', accountId: this.activeAccountId || undefined, url, qrDataUrl, startedAt, expiresAt: startedAt + 120_000 }
    return this.status()
  }

  async submitCode(code: string): Promise<AuthStatus> {
    if (this.state.phase !== 'pending' || !this.probe) { this.state = { phase: 'failed', message: 'no pending login — run /agy auth first' }; return this.status() }
    if (this.state.expiresAt && Date.now() > this.state.expiresAt) { this.state = { phase: 'failed', message: 'login window expired — restart with /agy auth' }; this.cancel(); return this.status() }
    this.state = { ...this.state, phase: 'submitting' }
    const proc = this.probe
    try { proc.child.stdin?.write(code.trim() + '\n') } catch { this.state = { phase: 'failed', message: 'probe stdin closed' }; return this.status() }
    let settleTimer: NodeJS.Timeout | null = null
    const outcome = await Promise.race([proc.outcome, new Promise<null>((r) => { settleTimer = setTimeout(() => r(null), CODE_SETTLE_MS) })])
    if (settleTimer !== null) clearTimeout(settleTimer)
    if (outcome === null) { this.state = { phase: 'failed', message: 'timed out waiting for agy to finish the exchange' }; this.cancel(); return this.status() }
    const ok = outcome.code === 0 && !looksLikeAuthFailure(outcome.stdout + outcome.stderrTail)
    this.signedInCache = { value: ok, at: Date.now() }
    this.state = ok ? { phase: 'ok', message: 'authenticated' } : { phase: 'failed', message: outcome.stderrTail.trim() || 'authorization code rejected' }
    this.probe = null
    return this.status()
  }

  cancelAuth(): AuthStatus { this.cancel(); this.state = { phase: 'signed-out', message: 'login cancelled' }; return this.status() }
  cancel(): void {
    if (this.probe) { this.probe.kill('abort'); this.probe = null }
    if (this.urlTimer) { clearTimeout(this.urlTimer); this.urlTimer = null }
    const waiter = this.urlWaiter; this.urlWaiter = null; waiter?.(null)
  }
  dispose(): void { this.cancel(); this.state = { phase: 'idle' } }
}
