import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { ok, type CommandDeps } from './shared.ts'

export const handleDoctor = async (deps: CommandDeps): Promise<CommandResult> =>
  ok('Diagnostic report written to `' + (await deps.runDoctor()) + '` — attach it when opening an issue.')
