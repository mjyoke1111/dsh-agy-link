// /agy command family dispatcher wired to ./commands/registry.ts.
import type { CommandDefinition, CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import { dispatchCommand } from './commands/registry.ts'
import { err, type CommandDeps, type GoalServiceLike } from './commands/shared.ts'
import { writeDoctorReport } from './diagnostics.ts'
import { runAgyOnce } from './oneshot.ts'
import type { HostServices } from './services.ts'

export type { CommandDeps } from './commands/shared.ts'

const WS_RE = /\s+/
const AGY_HINT = '<status|pool|use|add-account|enable-account|disable-account|remove-account|refresh-quota|clear-cooldown|auth|auth-status|auth-code|import|image|goal|session|conversations|btw|fork|grill|learn|compact|mcp|plugins|agents|skills|sync-ecosystem|models|mode|sandbox|agent|settings|transport|wakeup|effort|dispatch|dispatch-retries|parallel|max-concurrent|workspace|add-dir|clear|doctor|help>'

export function buildAgyCommandDeps(opts: {
  services: HostServices
  goals: () => GoalServiceLike | undefined
  agents: () => { get(id: unknown): unknown } | undefined
}): CommandDeps {
  const { services, goals, agents } = opts
  const { getConfig, log, bin, version, resolveVersion, store, pool, quota, catalog, auth, poolAuth, adapter, acpPool, ecosystem, imageService, readSessionImage, mediaDir, setOverride, notifyPicker, readEffortUnsupported, rememberEffortUnsupported, sessionsSvc, backgroundWakeup } = services
  return {
    cfg: getConfig, bin, version, auth: () => auth, catalog: () => catalog, store: () => store,
    pool: () => pool, poolAuth: () => poolAuth, quota: () => quota, lastRun: () => services.lastRun,
    imageService: () => imageService, readImage: readSessionImage, mediaDir,
    acpStatus: () => acpPool.status(), backgroundStatus: () => backgroundWakeup.status(),
    ecosystem: () => ecosystem, activeRun: (sid) => adapter.activeRun(sid),
    runOnce: (req) => runAgyOnce({
      cfg: getConfig, bin, pool: () => pool, agyVersion: version, resolveAgyVersion: resolveVersion,
      acquire: (sig) => services.semaphore.acquire(sig), log,
      effortUnsupported: () => readEffortUnsupported(), onEffortUnsupported: (m) => rememberEffortUnsupported(m),
    }, req),
    setOverride, notifyPicker, sessions: () => sessionsSvc(), goals, agents,
    runDoctor: async () => writeDoctorReport({
      cfg: getConfig, bin, version, catalog: () => catalog, store: () => store,
      recentLines: () => services.lastParser.recentLines,
      effortUnsupported: () => adapter.effortUnsupportedModels(),
      accounts: () => services.pool.getAccounts(),
    }),
  }
}

export function agyCommandDefinition(deps: CommandDeps): CommandDefinition {
  return {
    name: 'agy',
    description: 'Antigravity (agy CLI) bridge: status, login, models, mode, diagnostics, goal',
    recordInput: false,
    input: { hint: AGY_HINT, images: true },
    handler: (inv) => handle(deps, inv.rawInput, inv),
  }
}

async function handle(deps: CommandDeps, raw: string, invocation?: CommandInvocation): Promise<CommandResult> {
  const parts = raw.trim().split(WS_RE).filter(Boolean)
  try {
    return await dispatchCommand(deps, { sub: (parts[0] ?? 'help').toLowerCase(), arg: parts[1] ?? '', parts, raw, invocation })
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e))
  }
}
