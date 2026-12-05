import { readFile } from 'node:fs/promises'
import { formatRestrictedSubagentWarning, isRestrictedNativeSubagentTool } from '../../common/subagent-policy.ts'
import type { RunRecording } from '../../host/recording.ts'
import type { AttemptDeps, AttemptInput } from '../../provider/attempt.ts'
import type { AcpProcess } from './client.ts'
import { describePermissionRequest, resolvePermissionOutcome } from './protocol.ts'

export const FIRST_OUTPUT_GATE_MS = 20_000
export const firstLine = (text: string): string => (text.split('\n').find((l) => l.trim() !== '') ?? text).trim().slice(0, 240)

export function mergeAddDirs(...lists: ReadonlyArray<readonly string[] | undefined>): string[] {
  const out: string[] = [], seen = new Set<string>()
  for (const list of lists) for (const raw of list ?? []) { const s = raw.trim(); if (s && !seen.has(s)) { seen.add(s); out.push(s) } }
  return out
}

export function bindAcpPermissionBridge(
  proc: Pick<AcpProcess, 'setPermissionHandler' | 'setPermissionDenier'>, sid: string,
  input: Pick<AttemptInput, 'permissionMode' | 'sessionKey' | 'signal' | 'isAux'> & { cfg?: Pick<AttemptInput['cfg'], 'nativeSubagents'> },
  deps: Pick<AttemptDeps, 'requestApproval' | 'hostOwnsMcpApproval' | 'log'>, rejections?: Set<string>,
): () => void {
  const cleanups: Array<() => void> = []
  if (!input.isAux && input.cfg?.nativeSubagents === false && typeof proc.setPermissionDenier === 'function') {
    cleanups.push(proc.setPermissionDenier(sid, (toolName) => isRestrictedNativeSubagentTool(toolName)))
  }
  if (!input.isAux && deps.requestApproval && (input.permissionMode === 'auto' || input.permissionMode === 'accept-edits') && input.sessionKey) {
    const requestApproval = deps.requestApproval
    cleanups.push(proc.setPermissionHandler(sid, async (params) => {
      const desc = describePermissionRequest(params)
      try {
        const rawName = (params.toolCall as { name?: unknown } | undefined)?.name
        if (typeof rawName === 'string' && desc.callId && !input.signal?.aborted && deps.hostOwnsMcpApproval?.(rawName)) {
          const allowOnce = Array.isArray(params.options) && params.options.find((o) => o?.kind === 'allow_once' && typeof o.optionId === 'string' && o.optionId !== '')
          if (allowOnce) return { outcome: 'selected', optionId: allowOnce.optionId }
        }
        const outcome = await requestApproval({
          sessionKey: input.sessionKey, toolName: desc.toolName,
          ...(desc.callId ? { callId: desc.callId } : {}), ...(desc.reason ? { reason: desc.reason } : {}), ...(input.signal ? { signal: input.signal } : {}),
        })
        if (outcome === 'allowed-once') return resolvePermissionOutcome(params, 'allow')
        if (outcome === 'rejected') { if (desc.callId) rejections?.add(desc.callId); return resolvePermissionOutcome(params, 'deny') }
        return outcome === 'cancelled' ? { outcome: 'cancelled' } : null
      } catch (e) { deps.log?.('acp approval bridge error: ' + String(e)); return resolvePermissionOutcome(params, 'deny') }
    }))
  }
  return () => { for (const fn of cleanups) fn() }
}

export function maybeWarnRestrictedSubagent(toolName: string | undefined, rec: Pick<RunRecording, 'append'>, alreadyWarned: boolean, log?: (msg: string) => void): boolean {
  if (alreadyWarned || !toolName || !isRestrictedNativeSubagentTool(toolName)) return alreadyWarned
  const text = formatRestrictedSubagentWarning(toolName)
  rec.append({ kind: 'step', stepKey: 'acp-native-subagent-disabled', stepKind: 'subagent', text, state: 'ERROR', raw: { tool: toolName } })
  log?.(`acp: ${text}`); return true
}

export function resolveAcpPromptBudgets(
  cfg: Pick<AttemptInput['cfg'], 'timeoutMs' | 'longToolIdleMinutes' | 'maxTurnMinutes' | 'backgroundWakeup' | 'scheduleReleaseSeconds'>,
  input: Pick<AttemptInput, 'isAux' | 'isBackgroundAux'>,
): { idleMs: number; longToolIdleMs: number; maxTurnMs: number; scheduleReleaseMs: number } {
  return {
    idleMs: !input.isAux && cfg.timeoutMs >= 60_000 ? Math.max(cfg.timeoutMs, 15 * 60_000) : cfg.timeoutMs,
    longToolIdleMs: input.isBackgroundAux === true ? 0 : (cfg.longToolIdleMinutes > 0 ? cfg.longToolIdleMinutes * 60_000 : 0),
    maxTurnMs: input.isBackgroundAux === true ? Math.min(cfg.timeoutMs > 0 ? cfg.timeoutMs : 180_000, 180_000) : (cfg.maxTurnMinutes > 0 ? cfg.maxTurnMinutes * 60_000 : 0),
    scheduleReleaseMs: !input.isAux && cfg.backgroundWakeup && cfg.scheduleReleaseSeconds > 0 ? cfg.scheduleReleaseSeconds * 1000 : 0,
  }
}

export const formatScheduleReleaseNotice = (delayMs: number): { secs: number; text: string } => {
  const secs = Math.round(delayMs / 1000)
  return { secs, text: `[Schedule release] A one-shot timer (${secs}s) is armed and this turn is released so the session is free; the background wakeup opens a new turn when it fires.\n` }
}

export async function loadInlineAcpImages(supported: boolean, staged: readonly { path: string; mediaType: string }[] | undefined, maxBytes: number): Promise<Array<{ data: string; mimeType: string }>> {
  const out: Array<{ data: string; mimeType: string }> = []
  if (!supported || !staged?.length) return out
  for (const img of staged) {
    try { const buf = await readFile(img.path); if (buf.length > 0 && buf.length <= maxBytes) out.push({ data: buf.toString('base64'), mimeType: img.mediaType }) }
    catch { /* keep path fallback */ }
  }
  return out
}
