import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { err, HELP, ok, type CommandContext, type CommandDeps, type CommandHandler } from './shared.ts'
import { handleStatus } from './status.ts'
import { handlePool } from './pool.ts'
import { handleAuth } from './auth.ts'
import { handleConfig } from './config.ts'
import { handleSession, handleGoal, handleClear } from './session.ts'
import { handleModels } from './models.ts'
import { handleDoctor } from './doctor.ts'
import { handleCacheStats } from './cache.ts'
import { handleImage } from './image.ts'
import { handleEcosystem } from './ecosystem.ts'
import { handleSlashBridge } from './slash-bridge.ts'
import { handleConversations } from './conversations.ts'
import { handleSwarmStatus } from './swarm-status.ts'

interface CommandEntry { readonly subs: readonly string[]; readonly handle: CommandHandler }

export const COMMAND_REGISTRY: readonly CommandEntry[] = [
  { subs: ['status'], handle: handleStatus },
  { subs: ['pool', 'accounts', 'use', 'set-active', 'enable-account', 'disable-account', 'add-account', 'refresh-quota', 'clear-cooldown', 'remove-account', 'plan'], handle: handlePool },
  { subs: ['auth', 'auth-status', 'auth-code', 'import', 'import-token'], handle: handleAuth },
  { subs: ['models'], handle: handleModels },
  { subs: ['mode', 'sandbox', 'agent', 'settings', 'transport', 'wakeup', 'effort', 'dispatch', 'dispatch-retries', 'parallel', 'max-concurrent', 'workspace', 'add-dir', 'add-dirs'], handle: handleConfig },
  { subs: ['conversations', 'convs'], handle: handleConversations },
  { subs: ['swarm'], handle: handleSwarmStatus },
  { subs: ['goal'], handle: handleGoal },
  { subs: ['session'], handle: handleSession },
  { subs: ['clear'], handle: handleClear },
  { subs: ['image', 'img'], handle: handleImage },
  { subs: ['btw', 'fork', 'grill', 'grill-me', 'learn', 'compact'], handle: handleSlashBridge },
  { subs: ['plugins', 'mcp', 'agents', 'skills', 'sync-ecosystem', 'sync'], handle: handleEcosystem },
  { subs: ['doctor'], handle: handleDoctor },
  { subs: ['cache-stats', 'cache'], handle: handleCacheStats },
]

export async function dispatchCommand(deps: CommandDeps, ctx: CommandContext): Promise<CommandResult> {
  if (ctx.invocation?.attachments?.length && ctx.sub !== 'image' && ctx.sub !== 'img') return err(`/agy ${ctx.sub} does not accept image attachments.`)
  const hit = COMMAND_REGISTRY.find((e) => e.subs.includes(ctx.sub))
  return hit ? hit.handle(deps, ctx) : ok(HELP)
}
