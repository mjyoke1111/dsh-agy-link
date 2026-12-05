import type { PluginConfig } from '../../common/types.ts'
import { buildOrchestratorSettingsObject, isOrchestratorModel } from '../../common/orchestrator.ts'
import { resolveModelSlug } from '../../host/models.ts'
import { agySettingsFilePath, syncOrchestratorSettingsFileAt } from '../../runtime/agy/settings-sync.ts'
import { accountHome, type AccountEnvRef } from '../../runtime/net/account-env.ts'

export type OrchestratorPrep = { ok: true; settingsTag?: string } | { ok: false; reason: 'merge-failed' }

export function prepareOrchestratorSettingsForAcp(input: {
  cfg: PluginConfig; activeModel: string; account: AccountEnvRef | undefined; log?: (msg: string) => void
}): OrchestratorPrep {
  const effectiveModel = resolveModelSlug(input.activeModel === '' ? input.cfg.defaultModel : input.activeModel)
  if (!isOrchestratorModel(effectiveModel)) return { ok: true }
  const payload = buildOrchestratorSettingsObject(input.cfg)
  const file = agySettingsFilePath(accountHome(input.account))
  const sync = syncOrchestratorSettingsFileAt(file, payload, { clearRemovedSeats: true })
  if (sync === 'skipped') {
    input.log?.(`[agy-link] orchestrator settings could not be merged into ${file} — using the CLI path so --settings still applies`)
    return { ok: false, reason: 'merge-failed' }
  }
  if (sync === 'written') input.log?.(`[agy-link] orchestrator settings updated in ${file} — the next ACP process will read them`)
  return payload === undefined ? { ok: true } : { ok: true, settingsTag: JSON.stringify(payload) }
}
