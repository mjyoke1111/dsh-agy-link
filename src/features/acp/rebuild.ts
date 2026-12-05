import { resolveModelSlug } from '../../host/models.ts'
import type { AttemptDeps, AttemptInput } from '../../provider/attempt.ts'
import { deliverContext } from '../../provider/context-delivery.ts'
import { lastHistoryIndex } from '../../provider/history-boundary.ts'
import { buildDigest, utf8Bytes, wrapLiveRequest } from '../../provider/prompt-text.ts'
import { formatInterruptedSubagentsNotice, INTERRUPTED_SUBAGENTS_HEADER, mergeInterruptedSubagents, scanAliveSubagentsOnDisk } from '../../provider/subagent-recovery.ts'
import { plannedWatermarks } from '../../provider/system-budget.ts'
import type { AcpProcess } from './client.ts'
import type { AcpStdioMcpServer } from './session-ops.ts'

export async function rebuildAcpSession(opts: {
  deps: AttemptDeps; input: AttemptInput; proc: AcpProcess; previousSid: string; workspaceRoot: string; mcpServers?: readonly AcpStdioMcpServer[]
}): Promise<{ sid: string; prompt: string }> {
  const { deps, input, proc, previousSid, workspaceRoot } = opts
  const carriedSubs = !input.isAux
    ? mergeInterruptedSubagents(input.binding?.interruptedSubagents, scanAliveSubagentsOnDisk(previousSid, input.account?.dir))
    : []
  deps.log?.(`acp session ${previousSid} could not be restored — rebuilding with a full history digest`)
  try { deps.store.delete(input.sessionAccountKey) } catch { /* ignore */ }
  input.binding = undefined; input.systemWatermarks = undefined
  deps.appendAcpNotice?.(input.sessionKey, {
    kind: 'acp-reset',
    text: 'The persistent ACP session was reset; a new one was created with the conversation history carried over.',
  })
  const previousDirs = input.addDirs
  if (input.freshPromptPlan) {
    const fresh = await input.freshPromptPlan()
    Object.assign(input, {
      prompt: fresh.prompt, addDirs: fresh.addDirs, stagedImages: fresh.stagedImages,
      newlySentImageIds: fresh.newlySentImageIds, systemWatermarks: plannedWatermarks(fresh),
    })
  } else {
    const history = input.messages.slice(0, lastHistoryIndex(input.messages) + 1)
    const digest = buildDigest(history, 0, input.cfg.contextTransferMaxChars, { maxBytes: input.cfg.contextTransferFileMaxBytes, maxLineBytes: 40_000, includeTaskLine: false })
    const extraDirs: string[] = [], liveWrapped = wrapLiveRequest(input.prompt)
    const delivered = digest === '' ? '' : await deliverContext(digest, input.sessionKey, extraDirs, input.cfg, { liveRequestBytes: utf8Bytes(liveWrapped) })
    if (delivered) input.prompt = liveWrapped + delivered
    input.addDirs = [...input.addDirs, ...extraDirs]
  }
  let sid = previousSid
  if (input.addDirs.some((dir) => !previousDirs.includes(dir))) {
    if (typeof proc.closeSession === 'function') void proc.closeSession(previousSid)
    const reopened = await proc.openSession({
      cwd: workspaceRoot, addDirs: input.addDirs, ...(opts.mcpServers ? { mcpServers: opts.mcpServers } : {}),
      model: resolveModelSlug(input.activeModel || input.cfg.defaultModel), ...(input.effort ? { effort: input.effort } : {}),
      mode: input.permissionMode, ...(input.systemPromptAppend ? { systemPromptAppend: input.systemPromptAppend } : {}),
    })
    sid = reopened.sessionId
  }
  const subNotice = formatInterruptedSubagentsNotice(carriedSubs)
  if (subNotice && !input.prompt.includes(INTERRUPTED_SUBAGENTS_HEADER)) {
    input.prompt = subNotice + '\n\n' + input.prompt
  }
  return { sid, prompt: input.prompt }
}
