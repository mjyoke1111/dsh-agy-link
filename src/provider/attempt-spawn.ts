import { LlmError } from '@deepseek-ai/dsh-llm'
import { Err } from '../common/types.ts'
import { ensureIsolatedKeychain, startAgyProcess, type RunningProcess } from '../host/runner.ts'
import { agyHomeDirFor, snapshotAgyLogs, type AgyLogSnapshot } from '../host/agy-log.ts'
import { readAccountCredential } from '../domain/credentials/backup.ts'
import { accountTokenFilePath } from '../domain/credentials/docs.ts'
import { buildAgyEnv, pickProxy } from '../runtime/net/account-env.ts'
import {
  abortableDelay, brief, persistBindingOnResult,
  type AttemptDeps, type AttemptInput, type AttemptRecorder, type AttemptSlot, type SpawnPlan,
} from './attempt.ts'

function prepareIsolatedAccountHome(account: AttemptInput['account'], log?: (msg: string) => void): void {
  if (!account?.dir) return
  ensureIsolatedKeychain(account.dir)
  if (!account.systemHome) readAccountCredential(accountTokenFilePath(account, account.dir), log)
}

export interface SpawnedAttempt { proc: RunningProcess; runLogHome: string; runLogsBefore: AgyLogSnapshot }

export async function startAttemptProcess(
  deps: AttemptDeps, input: AttemptInput, spawn: SpawnPlan, recorder: AttemptRecorder, slot: AttemptSlot,
): Promise<SpawnedAttempt> {
  const { cfg, account, sessionKey, workspaceRoot, signal } = input
  if (signal?.aborted) {
    slot.releaseOnce()
    throw new LlmError('request aborted before the agy process was spawned', Err.AGY_ERROR)
  }
  prepareIsolatedAccountHome(account, deps.log)
  const runLogHome = agyHomeDirFor(account)
  const runLogsBefore = snapshotAgyLogs(runLogHome)
  const env = buildAgyEnv({
    ...(account === undefined ? {} : { account }), cfg,
    ...(sessionKey === '' ? {} : { sessionId: sessionKey }), telemetryFlags: cfg.disableTelemetry,
  })
  if (input.bridgeRoute && cfg.mcpConfigScope !== 'acp') env.DSH_MCP_ROUTE = input.bridgeRoute
  else delete env.DSH_MCP_ROUTE

  let proc: RunningProcess, spawned = false
  try {
    if (account) {
      const egressKey = pickProxy(account.proxyUrl, cfg.proxyUrl) || '__direct__'
      const delayMs = deps.spawnLimiter
        ? deps.spawnLimiter.reserveSpawnDelay(account.id, egressKey, deps.minSpawnIntervalMs)
        : Math.max(0, deps.minSpawnIntervalMs + Math.floor(Math.random() * 300) - (Date.now() - (deps.lastAccountSpawnTime.get(account.id) ?? 0)))
      if (delayMs > 0) await abortableDelay(delayMs, signal, 'request aborted before the agy process was spawned')
      deps.lastAccountSpawnTime.set(account.id, Date.now())
    }
    const slotHandoff = slot.armHandoff()
    proc = startAgyProcess({
      bin: input.bin, args: spawn.args,
      cwd: input.persistBinding && input.binding?.cwd ? input.binding.cwd : workspaceRoot,
      timeoutMs: cfg.timeoutMs,
      maxTurnMs: 'maxTurnMs' in recorder ? recorder.maxTurnMs : (cfg.maxTurnMinutes > 0 ? cfg.maxTurnMinutes * 60_000 : undefined),
      idleGraceMs: cfg.idleGraceMinutes > 0 ? Math.round(cfg.idleGraceMinutes * 60_000) : 0,
      signal, env, stdinPayload: spawn.stdinPayload,
      preemptAutoUpdate: cfg.suppressAgyAutoUpdate, reaper: cfg.agyReaper, idleKillMs: cfg.agyIdleKillMs,
      stderrKeepalive: true,
      onLine: (line) => recorder.feedLine(
        line,
        (ev) => { persistBindingOnResult(deps, input, recorder, ev); input.agyOnEvent?.(ev) },
        () => slotHandoff?.onFirstEvent(),
      ),
    })
    spawned = true
    recorder.attachProcess(proc)
    if (!input.isAux && sessionKey !== '') {
      recorder.rec.requestAbort = () => proc.kill('abort')
      deps.registerActiveRun(sessionKey, recorder.rec)
    }
    if (signal?.aborted) proc.kill('abort')
  } catch (e) {
    slot.releaseOnce(); deps.clearInFlightPrompt(sessionKey, spawn.prompt)
    throw new LlmError('failed to spawn agy: ' + brief(String(e)), Err.PROCESS_EXIT)
  } finally {
    if (!spawned) { slot.releaseOnce(); deps.clearInFlightPrompt(sessionKey, spawn.prompt) }
  }
  return { proc, runLogHome, runLogsBefore }
}
