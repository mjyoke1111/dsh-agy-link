import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { ok, type CommandDeps } from './shared.ts'

export async function handleModels(deps: CommandDeps): Promise<CommandResult> {
  const cat = await deps.catalog().forceRefresh()
  deps.notifyPicker?.()
  return ok([
    `**Antigravity models** — source: ${cat.source}${cat.lastError === undefined ? '' : ' — ' + cat.lastError}:`,
    ...cat.models.map((m) => `- \`${m.id}\` — ${m.name}${m.efforts ? ' — efforts: ' + m.efforts.join(' / ') : ''}`),
  ].join('\n'))
}
