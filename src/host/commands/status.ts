import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { classifyToolError } from '../recording.ts'
import { ok, type AcpStatusView, type CommandDeps } from './shared.ts'
import { cacheMetrics, formatCacheBucket } from '../cache-metrics.ts'
import { buildOrchestratorSettingsObject } from '../../common/orchestrator.ts'

function describeAcp(s: AcpStatusView): string {
  const parts = [`${s.activeProcesses} proc`, `${s.sessions} session(s)`]
  if ((s.drainingProcesses ?? 0) > 0) parts.push(`${s.drainingProcesses} draining`)
  if ((s.slotOverwriteDetectedCount ?? 0) > 0) parts.push(`slot overwrites: ${s.slotOverwriteDetectedCount}`)
  if (s.lastSlotRecoveryAt != null) parts.push(`slot recovered ${new Date(s.lastSlotRecoveryAt).toISOString()}`)
  return ` (${parts.join(', ')})`
}

export async function renderStatus(deps: CommandDeps): Promise<string> {
  const cfg = deps.cfg(), authHelper = deps.auth()
  let timer: NodeJS.Timeout | null = null
  const auth = authHelper ? await Promise.race([authHelper.resolvedStatus(), new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), 8_000) })]).finally(() => { if (timer) clearTimeout(timer) }) : undefined
  const cat = deps.catalog().get(), bindings = Object.keys(deps.store().all()).length, last = deps.lastRun()
  const errorKinds = last?.toolErrors.map(classifyToolError) ?? [], orch = buildOrchestratorSettingsObject(cfg), today = cacheMetrics.snapshot().today
  const bg = deps.backgroundStatus?.()
  return [
    '**dsh-agy-link status**',
    `- agy binary: ${deps.bin() ?? 'not found — install via https://antigravity.google/docs/cli/install'}`,
    `- version: ${deps.version() ?? 'unknown'}`,
    `- auth: ${auth ? auth.phase + (auth.message ? ' — ' + auth.message : '') : 'unknown'}`,
    `- permission mode: ${cfg.permissionMode}${cfg.permissionMode === 'skip' ? ' — WARNING: agy runs tools without approval' : ''}`,
    `- sandbox: ${cfg.sandbox ? 'on' : 'off'}`,
    `- transport: ${cfg.transport}${cfg.transport === 'acp' && deps.acpStatus ? describeAcp(deps.acpStatus()) : ''}`,
    `- background wakeup: ${cfg.backgroundWakeup ? 'on' : 'off'}${bg ? ` (watches: ${bg.activeWatches}, timers: ${bg.pendingTimers}, tasks: ${bg.pendingTasks})` : ''}`,
    ...(cfg.agent.trim() ? [`- agent: ${cfg.agent.trim()}`] : []),
    ...(cfg.agySettings.trim() ? [`- settings override: ${cfg.agySettings.trim()}`] : []),
    ...(orch ? [`- orchestrator: planner=${orch.planner ?? '(auto)'}, executor=${orch.executor ?? '(auto)'}`] : []),
    `- workspace: ${cfg.workspaceRoot || '(session cwd / process cwd)'}`,
    `- default model: ${cfg.defaultModel || '(agy default)'}`,
    `- default effort: ${cfg.defaultEffort || '(model default)'}`,
    `- catalog: ${cat.models.length} models — ${cat.source}${cat.lastError === undefined ? '' : ' — last error: ' + cat.lastError}`,
    `- conversation bindings: ${bindings}`,
    `- cache: ${today.turns === 0 ? 'no ACP turns yet' : formatCacheBucket(today)}`,
    `- last run process: ${last ? `${last.processOk ? 'ok' : last.processCode} — ${last.model} in ${Math.round(last.durationMs / 100) / 10}s` : 'none yet'}`,
    ...(last?.tokenSpeed && (last.tokenSpeed.measuredSteps > 0 || last.tokenSpeed.outputTokens > 0) ? [`- last run tokens: ${last.tokenSpeed.outputTokens} output tokens${last.tokenSpeed.avgTps !== null ? ` — avg ${last.tokenSpeed.avgTps.toFixed(1)} tok/s` : ''}${last.tokenSpeed.lastTps !== null ? ` (last generation step: ${last.tokenSpeed.lastTps.toFixed(1)} tok/s)` : ''}`] : []),
    ...(last && last.toolErrors.length > 0 ? [
      `- last run tool errors (${last.toolErrors.length}): ${last.toolErrors.join(' | ')}`,
      ...(errorKinds.includes('missing_file') ? ['- Guidance: `missing_file` — verify the expected workspace/artifact path for this conversation; do not invent paths or bypass protections.'] : []),
      ...(errorKinds.includes('system_protection') ? ['- Guidance: `system_protection` — AGY hardcoded system protection remains enforced; do not attempt a bypass.'] : []),
      ...(errorKinds.includes('approval') && cfg.permissionMode !== 'skip' ? ['- Note: in headless operation, agy can automatically deny a tool under this mode; the raw denial above is not evidence of a human approval or denial.'] : []),
    ] : []),
  ].join('\n')
}

export const handleStatus = async (deps: CommandDeps): Promise<CommandResult> => ok(await renderStatus(deps))
