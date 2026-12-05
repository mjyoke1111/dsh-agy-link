// Registers the localized top-level slash commands (`/a*`, `/atw`, `/tsl`) and
// re-registers them live whenever `commandLocale` changes via Settings or HTTP.
import type { CommandDefinition } from '@deepseek-ai/dsh-commands'
import type { PluginConfig } from '../common/types.ts'
import type { BtwService } from '../features/btw/service.ts'
import { agySlashCommandDefinitions } from './agy-slash-commands.ts'
import { btwCommandDefinition } from './btw-command.ts'
import type { CommandDeps } from './commands/shared.ts'
import type { TranslationService } from './translate.ts'
import { tslCommandDefinition, type TslSessionAuto } from './tsl-command.ts'

export interface CommandRegistrarLike {
  register(def: CommandDefinition): unknown
}

export interface LocalizedCommandsControllerOpts {
  commands: CommandRegistrarLike
  getConfig: () => PluginConfig
  agyDeps: () => CommandDeps
  armForcedPlan: (sessionId: string) => void
  clearForcedPlan: (sessionId: string) => void
  planMode: () => { enter?: (agent: unknown) => unknown } | undefined
  btw: () => BtwService
  isWebActive: () => boolean
  translation: () => TranslationService
  setOverride: (key: string, value: unknown) => void
  sessionAuto: TslSessionAuto
  sessions: () => { get(id: unknown): unknown } | undefined
}

export function createLocalizedCommandsController(opts: LocalizedCommandsControllerOpts): {
  sync: () => void
  dispose: () => void
} {
  let disposers: Array<() => void> = []

  const dispose = (): void => {
    for (const fn of disposers) {
      try { fn() } catch { /* host may already have torn down */ }
    }
    disposers = []
  }

  const registerTracked = (def: CommandDefinition): void => {
    const res = opts.commands.register(def)
    if (typeof res === 'function') disposers.push(res as () => void)
  }

  const sync = (): void => {
    dispose()
    const cfg = opts.getConfig()
    if (cfg.slashCommandsEnabled !== false) {
      for (const def of agySlashCommandDefinitions({
        deps: opts.agyDeps,
        armForcedPlan: opts.armForcedPlan,
        clearForcedPlan: opts.clearForcedPlan,
        planMode: opts.planMode,
      })) {
        registerTracked(def)
      }
    }
    if (cfg.btwEnabled !== false) {
      registerTracked(
        btwCommandDefinition({
          btw: opts.btw,
          isWebActive: opts.isWebActive,
          inline: () => opts.getConfig().btwInline,
          locale: () => opts.getConfig().commandLocale,
        }),
      )
    }
    if (cfg.tslEnabled !== false) {
      registerTracked(
        tslCommandDefinition({
          cfg: opts.getConfig,
          translate: opts.translation,
          setOverride: opts.setOverride,
          sessionAuto: opts.sessionAuto,
          sessions: opts.sessions,
        }),
      )
    }
  }

  return { sync, dispose }
}
