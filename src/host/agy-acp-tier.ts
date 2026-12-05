// Active subscription-tier probe over `agy acp` (`_meta.antigravity.tier`).
import type { ChildProcess } from 'node:child_process'
import { tmpdir } from 'node:os'
import type { AccountPlanTier, ManagedAccount } from '../common/pool-types.ts'
import { parseAcpPlanTier } from '../common/plan-tier.ts'
import { CLI_USAGE_TIMEOUT_RETRY_MS } from '../common/timeouts.ts'
import { spawnAcpChild } from '../features/acp/spawn.ts'
import { consoleOutputEncoding, makeLineDecoder } from '../runtime/agy/console.ts'
import { supportsSshIsolation, withAgyQuietEnv } from '../runtime/agy/env.ts'
import { killTree } from '../runtime/agy/process.ts'
import { preemptAgyAutoUpdate } from './auto-updater.ts'
import { acquireCrossProcessSlotLock, credentialSlotMutex } from './credential-slot.ts'

export interface ReadAgyAcpPlanTierOptions { bin: string; env: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal; preemptAutoUpdate?: boolean }
export interface ProbeCliPlanTierDeps {
  account: ManagedAccount; bin: string | null | undefined; agyVersion: string | null; env: NodeJS.ProcessEnv
  preemptAutoUpdate: boolean; skipUntil: Map<string, number>
  cliSlotHoldsAccount: (account: ManagedAccount) => Promise<boolean>
  prepareCliToken: (account: ManagedAccount, withSlotSync?: boolean) => Promise<boolean>
  poolDir?: string; readTier?: typeof readAgyAcpPlanTier
}

const NODE_BIN_RE = /\.(?:m?js|cjs)$/i, CR_RE = /\r$/

export async function readAgyAcpPlanTier(opts: ReadAgyAcpPlanTierOptions): Promise<AccountPlanTier | null> {
  if (opts.signal?.aborted) return null
  const cwd = tmpdir(), env = withAgyQuietEnv(opts.env)
  if (opts.preemptAutoUpdate !== false && !NODE_BIN_RE.test(opts.bin)) preemptAgyAutoUpdate(env)
  let child: ChildProcess
  try { child = spawnAcpChild({ bin: opts.bin, cwd }, ['acp', '--disable-telemetry'], env) } catch { return null }

  let nextId = 1, lineBuf = '', closed = false
  const pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (err: Error) => void }>()
  const failAll = (err: Error): void => { closed = true; for (const e of pending.values()) e.reject(err); pending.clear() }
  const dec = makeLineDecoder(consoleOutputEncoding())
  child.stdin?.on('error', () => {})
  child.stderr?.on('data', () => {})
  child.stdout?.on('data', (chunk: Buffer) => {
    const text = dec.push(chunk)
    if (!text) return
    lineBuf += text
    let nl: number
    while ((nl = lineBuf.indexOf('\n')) >= 0) {
      const line = lineBuf.slice(0, nl).replace(CR_RE, '').trim()
      lineBuf = lineBuf.slice(nl + 1)
      if (!line.startsWith('{')) continue
      let msg: Record<string, unknown>
      try { msg = JSON.parse(line) as Record<string, unknown> } catch { continue }
      if (typeof msg.id !== 'number') continue
      const wait = pending.get(msg.id)
      if (!wait) continue
      pending.delete(msg.id)
      const errObj = msg.error as { message?: string; code?: number } | undefined
      if (errObj && typeof errObj === 'object') wait.reject(new Error(errObj.message || `ACP error ${String(errObj.code ?? '')}`))
      else wait.resolve((msg.result as Record<string, unknown> | undefined) ?? {})
    }
  })
  child.on('error', (err) => failAll(err instanceof Error ? err : new Error(String(err))))
  child.on('close', () => failAll(new Error('agy acp closed')))
  const onAbort = (): void => { failAll(new Error('aborted')); killTree(child) }
  opts.signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => { failAll(new Error('timeout')); killTree(child) }, opts.timeoutMs ?? 12_000)
  timer.unref?.()

  const rpc = (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (closed || !child.stdin) return Promise.reject(new Error('agy acp closed'))
    const id = nextId++
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      try { child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n') }
      catch (err) { pending.delete(id); reject(err instanceof Error ? err : new Error(String(err))) }
    })
  }

  try {
    const initRes = await rpc('initialize', { protocolVersion: 1, clientCapabilities: {} })
    const caps = (initRes.agentCapabilities ?? initRes.capabilities) as { _meta?: { antigravity?: { tier?: unknown } } } | undefined
    if (caps?._meta?.antigravity?.tier !== true) return null
    const listRes = await rpc('session/list', { cwd }).catch(() => null)
    const sessions = Array.isArray(listRes?.sessions) ? listRes.sessions : []
    const first = sessions.find((s): s is Record<string, unknown> => !!s && typeof s === 'object' && typeof (s as Record<string, unknown>).sessionId === 'string' && ((s as Record<string, unknown>).sessionId as string).trim() !== '')
    if (first) {
      const targetSid = (first.sessionId as string).trim(), targetCwd = typeof first.cwd === 'string' && first.cwd.trim() ? first.cwd : cwd
      const resumed = await rpc('session/resume', { sessionId: targetSid, cwd: targetCwd, mcpServers: [] }).catch(() => null)
      if (resumed) {
        const sid = typeof resumed.sessionId === 'string' && resumed.sessionId ? resumed.sessionId : targetSid, tier = parseAcpPlanTier(resumed)
        await rpc('session/close', { sessionId: sid }).catch(() => undefined)
        if (tier !== undefined) return tier
      }
    }
    const created = await rpc('session/new', { cwd, mcpServers: [] }), tier = parseAcpPlanTier(created)
    if (typeof created.sessionId === 'string' && created.sessionId) await rpc('session/close', { sessionId: created.sessionId }).catch(() => undefined)
    return tier ?? null
  } catch { return null } finally {
    clearTimeout(timer); opts.signal?.removeEventListener('abort', onAbort); failAll(new Error('closed'))
    try { child.stdin?.end() } catch { /* ignore */ }
    killTree(child)
  }
}

export async function probeCliPlanTierWithGate(deps: ProbeCliPlanTierDeps): Promise<AccountPlanTier | null> {
  const { account, bin, skipUntil } = deps
  if (!bin || Date.now() < (skipUntil.get(account.id) ?? 0)) return null
  const reader = deps.readTier ?? readAgyAcpPlanTier
  const runProbe = async (): Promise<AccountPlanTier | null> => {
    const tier = await reader({ bin, env: deps.env, preemptAutoUpdate: deps.preemptAutoUpdate })
    if (tier === null) skipUntil.set(account.id, Date.now() + CLI_USAGE_TIMEOUT_RETRY_MS)
    else skipUntil.delete(account.id)
    return tier
  }
  if (Boolean(account.dir && !account.systemHome)) {
    const canIsolate = supportsSshIsolation(deps.agyVersion) || (process.platform !== 'win32' && account.quotaUnavailable?.reason === 'no_summary_access')
    return canIsolate && (await deps.prepareCliToken(account, false)) ? runProbe() : null
  }
  let releaseMutex: (() => void) | null = null, releaseFileLock: (() => void) | null = null
  if (process.platform === 'win32') {
    try {
      releaseMutex = await credentialSlotMutex.acquire({ timeoutMs: 4_000, pollMs: 500, shouldProceed: () => true })
      if (deps.poolDir) releaseFileLock = await acquireCrossProcessSlotLock(deps.poolDir, { timeoutMs: 4_000, holder: 'acp-tier-probe' })
    } catch { releaseMutex?.(); return null }
  }
  try {
    return (await deps.cliSlotHoldsAccount(account)) && (await deps.prepareCliToken(account, true)) ? await runProbe() : null
  } finally {
    try { releaseFileLock?.() } catch { /* ignore */ }
    releaseMutex?.()
  }
}
