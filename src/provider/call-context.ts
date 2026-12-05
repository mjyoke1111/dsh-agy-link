import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { AgyGenerateOptions, AgyTranslateSession } from '../common/protocol.ts'
import { Err, type PermissionMode, type PluginConfig } from '../common/types.ts'
import { stateDir } from '../common/config.ts'
import { agyBinDiagnostics } from '../runtime/agy/bin.ts'

export type KnownCallPurpose = 'chat' | 'compaction' | 'session-title' | 'translation' | 'image'
export type CallPurpose = KnownCallPurpose | (string & {})

const KNOWN_CALL_PURPOSES: ReadonlySet<string> = new Set<KnownCallPurpose>(['chat', 'compaction', 'session-title', 'translation', 'image'])
const VALID_MODES: ReadonlySet<string> = new Set(['skip', 'auto', 'plan', 'accept-edits'])

export interface CallContext {
  cfg: PluginConfig; bin: string; purpose: CallPurpose
  isReview: boolean; isTitle: boolean; isCompaction: boolean; isTranslate: boolean; isImage: boolean
  isCustomAux: boolean; isAux: boolean; translateSession: AgyTranslateSession | null; isTranslateSession: boolean
  permissionMode: PermissionMode; sessionKey: string; workspaceRoot: string
  neutralAuxWorkspace: boolean; isCodeMode: boolean; hasToolSupport: boolean
}

export interface CallContextInput {
  options: AgyGenerateOptions; cfg: PluginConfig; bin: string | null
  sessionCwd?: (sessionKey: string) => string | undefined
  warnOnce: (key: string, message: string) => void; cwd?: string
}

function auxWorkspaceDir(): string {
  const dir = join(stateDir(), 'aux-cwd')
  try { mkdirSync(dir, { recursive: true }); return dir } catch { return stateDir() }
}

export function effectivePermissionMode(configured: PermissionMode, dshPlanMode: boolean, isAux: boolean): PermissionMode {
  return dshPlanMode && !isAux ? 'plan' : configured
}

export function agyNotInstalledMessage(cfg: PluginConfig): string {
  const diag = agyBinDiagnostics(cfg)
  const lines = [
    'agy binary not found — install it via https://antigravity.google/docs/cli/install',
    `probed ${diag.probed.length} location(s): ${diag.probed.join(', ')}`,
    ...(diag.configured ? [`configured agyBin (${diag.configured}) does not exist either`] : []),
    diag.installHint,
    'if agy is installed elsewhere, set the plugin config agyBin to its absolute path, or the DSH_AGY_BIN environment variable',
    'run /agy doctor for a full report',
  ]
  return lines.join('\n')
}

export function resolveCallContext(input: CallContextInput): CallContext {
  const { options, cfg, bin } = input
  if (!bin) throw new LlmError(agyNotInstalledMessage(cfg), Err.AGY_NOT_INSTALLED)
  const isReview = typeof options.system === 'string' && options.system.includes('REVIEW_POLICY')
  const declared = typeof options.purpose === 'string' ? options.purpose.trim() : ''
  const purpose: CallPurpose = declared || 'chat'
  const isTitle = purpose === 'session-title', isCompaction = purpose === 'compaction'
  const isTranslate = purpose === 'translation', isImage = purpose === 'image'
  const isCustomAux = !KNOWN_CALL_PURPOSES.has(purpose)
  const isAux = isCompaction || isTitle || isReview || isTranslate || isImage || isCustomAux
  const imageMode = isImage ? options.agyPermissionMode : undefined
  const permissionMode: PermissionMode = imageMode && VALID_MODES.has(imageMode)
    ? imageMode : (isAux && !isTitle && !isImage ? 'plan' : cfg.permissionMode)
  const rawTranslate = isTranslate ? options.agyTranslateSession : undefined
  const translateSession: AgyTranslateSession | null = rawTranslate === undefined
    ? null : { setup: String(rawTranslate.setup ?? ''), text: String(rawTranslate.text ?? '') }
  const isTranslateSession = translateSession !== null
  if (isAux && !isReview && !isTranslate && !isImage && !cfg.allowAuxiliary) {
    throw new LlmError('auxiliary calls are disabled for the antigravity route (allowAuxiliary: false)', Err.AUX_DISABLED)
  }
  const toolNames = new Set((options.tools ?? []).map((t) => t.name))
  const isCodeMode = toolNames.has('run_code') && !toolNames.has('agy_tool')
  const hasToolSupport = options.tools === undefined || toolNames.has('agy_tool') || toolNames.has('run_code')
  const sessionKey = options.sessionId !== undefined ? String(options.sessionId) : ''
  let workspaceRoot = cfg.workspaceRoot
  if (workspaceRoot === '') {
    const fromSession = sessionKey ? input.sessionCwd?.(sessionKey) : undefined
    if (fromSession) workspaceRoot = fromSession
    else {
      workspaceRoot = input.cwd ?? process.cwd()
      const hashedHint = sessionKey.startsWith('h:session:')
        ? ' (hashed sessionId suggests another plugin/middleware rewrote options.sessionId; set workspaceRoot as a workaround)' : ''
      input.warnOnce('cwd:' + (sessionKey || 'anon'), `session workspace unresolved (sessionId=${sessionKey || 'none'}) — running agy in the DSH process cwd: ${workspaceRoot}${hashedHint}`)
    }
  }
  const neutralAuxWorkspace = cfg.auxNeutralWorkspace && cfg.workspaceRoot === '' && (isTitle || isCompaction || isTranslate || isCustomAux)
  if (neutralAuxWorkspace) workspaceRoot = auxWorkspaceDir()
  return {
    cfg, bin, purpose, isReview, isTitle, isCompaction, isTranslate, isImage, isCustomAux, isAux,
    translateSession, isTranslateSession, permissionMode, sessionKey, workspaceRoot, neutralAuxWorkspace, isCodeMode, hasToolSupport,
  }
}
