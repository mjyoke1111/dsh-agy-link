import { LlmError, type Message } from '@deepseek-ai/dsh-llm'
import { bridgeAllows, projectBridgeTools } from '../common/bridge-tools.ts'
import { NATIVE_SUBAGENTS_DISABLED_NOTICE } from '../common/subagent-policy.ts'
import { Err, type PluginConfig } from '../common/types.ts'
import type { AgyGenerateOptions } from '../common/protocol.ts'
import type { ManagedAccount } from '../common/pool-types.ts'
import type { CompactionNotice } from '../common/compaction.ts'
import type { SessionBinding } from '../host/sessions.ts'
import { ASK_BRIDGE_PREFIX, askAnswerPrompt, askQuestionsOfCall } from '../host/dsh-ask.ts'
import { lastHistoryIndex } from './history-boundary.ts'
import { resolvePromptBinding, type PromptPlanDeps } from './prompt-binding.ts'
export type { ActiveRunView, PromptPlanDeps } from './prompt-binding.ts'
import { protectTrailingRequest } from './live-last-request.ts'
import { promptBudgetBytes } from './prompt-budget.ts'
import type { CallContext } from './call-context.ts'
import { buildCompactionPrompt } from './compaction-prompt.ts'
import { toolCallIdOf } from './continuation.ts'
import { stageHistoricalAttachments, stageLivePromptMedia } from './history-media.ts'
import { plannedWatermarks, systemDelta, systemPrefix, type SystemWatermarks } from './system-budget.ts'
import { deliverSystemPrompt } from './system-delivery.ts'
import { extractLeadingAgySlash, formatWithLeadingAgySlash } from './leading-slash.ts'
import { AUTO_RESUME_CONTINUATION_NOTICE, formatInterruptedSubagentsNotice, isAutoResumeContinuation, mergeInterruptedSubagents, scanAliveSubagentsOnDisk } from './subagent-recovery.ts'
import type { PurposePolicy } from './purpose-policy.ts'
import {
  buildDigest, isForeignAssistant, isSyntheticHarnessMessage, isToolResultMessage,
  latestUserMessageAny, latestUserTaskText, textOf, utf8Bytes, wrapLiveRequest,
} from './prompt-text.ts'

export interface PromptPlanInput {
  bridgeServer?: string; options: AgyGenerateOptions; cfg: PluginConfig; ctx: CallContext
  policy: PurposePolicy; account: ManagedAccount | undefined; model: string; activeModel: string; deps: PromptPlanDeps
}

export interface PromptPlan extends SystemWatermarks {
  prompt: string; stagedDirs: string[]; addDirs: string[]; binding: SessionBinding | undefined
  bindingKey: string; persistBinding: boolean; sessionAccountKey: string; currentModel: string
  compactionNotice: CompactionNotice | undefined; newlySentImageIds: string[]
  stagedImages: Array<{ path: string; mediaType: string }>; messages: readonly Message[]; lastAssistantIdx: number
}

const AGY_BUILTIN_TOOLS = new Set([
  'send_message', 'invoke_subagent', 'define_subagent', 'manage_subagents', 'schedule', 'swarm',
  'run_workflow', 'read_file', 'view_file', 'write_file', 'write_to_file', 'edit_file', 'run_command',
  'list_dir', 'grep_search', 'find_by_name', 'replace_file_content', 'multi_replace_file_content',
  'manage_task', 'update_steps', 'update_focus', 'search_web', 'read_url_content', 'generate_image',
])

function bridgeRouting(server: string, tools: NonNullable<AgyGenerateOptions['tools']>, cfg: PluginConfig): string {
  const exposed = projectBridgeTools(tools, bridgeAllows(cfg.mcpBridgeScope, cfg.mcpToolAllowlist))
  if (!exposed.length) return ''
  const colliding = exposed.filter(({ tool, name }) => AGY_BUILTIN_TOOLS.has(tool.name) || AGY_BUILTIN_TOOLS.has(name))
  let hint = `For this DSH session, use the tools exposed on MCP server ${server}. Use its advertised tool names and schemas for the current step. If a DSH tool is unavailable or its permission is denied, report it. Do not retry a denied call or route it through another tool. Do not read MCP configuration files to discover tools.`
  if (colliding.length) {
    const labels = colliding.map(({ tool, name }) => (tool.name === name ? name : `${tool.name} (MCP name ${name})`))
    hint += ` For ${labels.join(', ')}, you MUST use MCP server ${server} in this DSH session. Never call AGY's same-named built-in tools for these operations.`
  }
  return hint + '\n\n'
}

type DigestMode = 'none' | 'first' | 'foreign'

function trailingSpanOf(messages: readonly Message[]): { lastAssistantIdx: number; trailingUser: Message[] } {
  const lastAssistantIdx = lastHistoryIndex(messages)
  const trailingUser = messages.slice(lastAssistantIdx + 1).filter((m) => {
    const role = (m as { role?: string }).role
    return role === 'user' || role === 'tool'
  })
  return { lastAssistantIdx, trailingUser }
}

const resolveAddDirs = (workspaceRoot: string, stagedDirs: string[], neutralAux: boolean): string[] =>
  neutralAux ? [...stagedDirs] : (!workspaceRoot || stagedDirs.includes(workspaceRoot) ? stagedDirs : [workspaceRoot, ...stagedDirs])

export async function buildPromptPlan(input: PromptPlanInput, freshConversation = false): Promise<PromptPlan> {
  const { options, cfg, ctx, policy, account, activeModel, deps } = input
  const { isAux, isTranslateSession, translateSession, sessionKey, isImage, workspaceRoot, neutralAuxWorkspace } = ctx
  const messages = options.messages
  const { lastAssistantIdx, trailingUser } = trailingSpanOf(messages)
  const bindingKey = isTranslateSession && sessionKey !== '' ? `${sessionKey}#tsl` : sessionKey
  let persistBinding = policy.persistBinding(isTranslateSession)
  const sessionAccountKey = account ? `${bindingKey}:${account.id}` : bindingKey
  const currentModel = activeModel === '' ? cfg.defaultModel : activeModel

  const resolvedBinding = freshConversation || !persistBinding
    ? { binding: undefined, compactionNotice: undefined, foreignOneShot: false }
    : resolvePromptBinding({ cfg, ctx, account, activeModel, currentModel, persistBinding, bindingKey, sessionAccountKey, messages, lastAssistantIdx, deps })
  const { binding, compactionNotice } = resolvedBinding
  if (resolvedBinding.foreignOneShot === true) persistBinding = false
  const stagedDirs: string[] = []
  const branch = buildBranchPrompt({ options, cfg, ctx, translateSession, isTranslateSession, isImage, binding, lastAssistantIdx, messages })
  let prompt = branch.prompt
  const leadingSlash = !isAux && !isImage && !isTranslateSession ? extractLeadingAgySlash(prompt) : null
  if (leadingSlash) prompt = leadingSlash.rest

  let historicalStagedIds: string[] = [], coveredHistory = false
  if (branch.digest !== 'none') {
    const d = await applyContextDigest({ mode: branch.digest, cfg, ctx, binding, messages, lastAssistantIdx, prompt, stagedDirs, deps, ...(account?.dir ? { accountHome: account.dir } : {}) })
    prompt = d.prompt; historicalStagedIds = d.stagedIds; coveredHistory = d.coveredHistory
  }
  const newlySentImageIds: string[] = [...historicalStagedIds]
  const stagedImages: Array<{ path: string; mediaType: string }> = []
  if (!isAux) {
    const staged = await stageLivePromptMedia({
      cfg, sessionKey, messages, trailingUser, lastAssistantIdx, binding, coveredHistory, extraSentIds: historicalStagedIds, prompt,
      ...(deps.readImage ? { readImage: deps.readImage } : {}),
    })
    prompt = staged.prompt
    if (staged.stagedDir !== null && !stagedDirs.includes(staged.stagedDir)) stagedDirs.push(staged.stagedDir)
    newlySentImageIds.push(...staged.stagedIds)
    stagedImages.push(...staged.stagedImages)
  }
  const routing = (input.bridgeServer && options.tools?.length ? bridgeRouting(input.bridgeServer, options.tools, cfg) : '')
    + (!cfg.nativeSubagents && !isAux ? `${NATIVE_SUBAGENTS_DISABLED_NOTICE}\n\n` : '')
  const forward = (cfg.forwardSystemPrompt && !isAux) || ctx.isReview || ctx.isTitle || (ctx.isCustomAux && typeof options.system === 'string' && options.system.trim() !== '')
  const bindingForDelta = persistBinding ? binding : undefined
  const delta = forward ? systemDelta(options.system, messages, cfg.cloakSystemPrompt, !isAux, bindingForDelta) : undefined
  const maxBytes = promptBudgetBytes(cfg)
  if (delta && !isAux) {
    const prefixExpired = Boolean(bindingForDelta?.prefixFilesExpireAt && bindingForDelta.prefixFilesExpireAt <= Date.now())
    delta.nextPrefixFilesExpireAt = prefixExpired ? undefined : bindingForDelta?.prefixFilesExpireAt
    const refreshDelta = prefixExpired ? systemDelta(options.system, messages, cfg.cloakSystemPrompt, !isAux, undefined) : undefined
    const slashBytes = leadingSlash ? utf8Bytes(leadingSlash.commandLine) + 2 : 0
    const latest = utf8Bytes(prompt) + slashBytes + utf8Bytes(routing) > maxBytes ? latestUserTaskText(messages) : undefined
    const delivered = await deliverSystemPrompt(delta, prompt, routing, sessionKey, stagedDirs, slashBytes, maxBytes, latest, refreshDelta)
    prompt = delivered.prompt; delta.nextPrefixFilesExpireAt = delivered.expiresAt
  } else {
    prompt = routing + [delta ? systemPrefix(delta.system, delta.snapshots) : '', prompt].filter(Boolean).join('\n\n')
  }
  if (leadingSlash) prompt = formatWithLeadingAgySlash({ ...leadingSlash, rest: '' }, prompt)
  if (prompt.trim() === '') {
    throw new LlmError(isAux ? 'request carries no user text to forward to agy' : 'request carries no user text or images to forward to agy', Err.AGY_ERROR)
  }
  if (lastAssistantIdx < 0 && !isImage && !isTranslateSession && !(isAux && options.purpose === 'compaction')) {
    prompt = protectTrailingRequest(prompt, messages, maxBytes)
  }
  if (compactionNotice && compactionNotice.afterTokens <= 0) compactionNotice.afterTokens = Math.max(100, Math.round(prompt.length / 3.5))
  return {
    prompt, stagedDirs, addDirs: resolveAddDirs(workspaceRoot, stagedDirs, neutralAuxWorkspace), binding, bindingKey,
    persistBinding, sessionAccountKey, ...(delta ? plannedWatermarks(delta) : {}),
    currentModel, compactionNotice, newlySentImageIds, stagedImages, messages, lastAssistantIdx,
  }
}

function buildBranchPrompt(input: {
  options: AgyGenerateOptions; cfg: PluginConfig; ctx: CallContext; translateSession: CallContext['translateSession']
  isTranslateSession: boolean; isImage: boolean; binding: SessionBinding | undefined; lastAssistantIdx: number; messages: readonly Message[]
}): { prompt: string; digest: DigestMode } {
  const { options, cfg, ctx, translateSession, isTranslateSession, isImage, binding, lastAssistantIdx, messages } = input
  if (isImage) return { prompt: typeof options.agyImagePrompt === 'string' ? options.agyImagePrompt : '', digest: 'none' }
  if (isTranslateSession) {
    const last = messages[messages.length - 1] ?? messages[0]
    const text = translateSession?.text ? translateSession.text : (last ? textOf(last) : '')
    const prompt = binding === undefined && translateSession ? translateSession.setup + (translateSession.setup ? '\n\n=====\n\n' : '') + text : text
    return { prompt, digest: 'none' }
  }
  if (ctx.isAux && options.purpose === 'compaction') return { prompt: buildCompactionPrompt(messages, cfg.compactionMaxChars, promptBudgetBytes(cfg)), digest: 'none' }
  return { prompt: buildChatPromptText({ binding, lastAssistantIdx, messages }), digest: binding === undefined ? (lastAssistantIdx >= 0 ? 'first' : 'none') : 'foreign' }
}

function buildChatPromptText({ binding, lastAssistantIdx, messages }: { binding: SessionBinding | undefined; lastAssistantIdx: number; messages: readonly Message[] }): string {
  const trailingStart = binding !== undefined ? Math.max(Math.min(binding.lastMessageCount, messages.length), lastAssistantIdx + 1) : lastAssistantIdx + 1
  const effectiveTrailingUser = messages.slice(trailingStart).filter((m) => {
    const role = (m as { role?: string }).role
    return (role === 'user' || role === 'tool') && !isSyntheticHarnessMessage(m)
  })
  const taskText = latestUserTaskText(messages) || latestUserMessageAny(messages)
  const dropToolPayloads = binding !== undefined
  const isBridgeToolResult = (m: Message): boolean => {
    if (!isToolResultMessage(m)) return false
    const cid = toolCallIdOf(m)
    return cid !== null && cid.startsWith('agytc-bridge-')
  }
  const bridgeText = (m: Message): string => {
    const cid = toolCallIdOf(m)
    return cid !== null && cid.startsWith(ASK_BRIDGE_PREFIX) ? askAnswerPrompt(textOf(m), askQuestionsOfCall(cid, messages) ?? []) : textOf(m)
  }
  const trailingText = effectiveTrailingUser.filter((m) => !(dropToolPayloads && isToolResultMessage(m) && !isBridgeToolResult(m))).map(bridgeText).filter((s) => s.trim() !== '')
  const trailingJoined = trailingText.join('\n\n')
  let prompt: string
  if (effectiveTrailingUser.some(isBridgeToolResult) && trailingJoined !== '') prompt = trailingJoined
  else if (taskText !== '') prompt = trailingText.includes(taskText) || trailingJoined.includes(taskText) ? trailingJoined : (trailingJoined === '' ? taskText : taskText + '\n\n' + trailingJoined)
  else prompt = trailingJoined
  if (prompt === '' && dropToolPayloads && effectiveTrailingUser.length > 0) {
    return '[continue — the tool output for your last tool call is already in this conversation]'
  }
  return prompt
}

async function deliverHistorySpan(
  span: readonly Message[], alreadySentIds: readonly string[], prompt: string, stagedDirs: string[],
  cfg: PluginConfig, ctx: CallContext, deps: PromptPlanDeps, stageMedia: boolean,
): Promise<{ prompt: string; stagedIds: string[] }> {
  const hist = stageMedia
    ? await stageHistoricalAttachments({ cfg, sessionKey: ctx.sessionKey, messages: span, alreadySentIds, ...(deps.readImage ? { readImage: deps.readImage } : {}) })
    : { attachmentsByMessage: new Map(), stagedDir: null, stagedIds: [] }
  if (hist.stagedDir !== null && !stagedDirs.includes(hist.stagedDir)) stagedDirs.push(hist.stagedDir)
  const digest = buildDigest(span, 0, cfg.contextTransferMaxChars, {
    maxBytes: cfg.contextTransferFileMaxBytes, maxLineBytes: 40_000, includeTaskLine: false,
    ...(hist.attachmentsByMessage.size > 0 ? { attachmentsByMessage: hist.attachmentsByMessage } : {}),
  })
  if (!digest) return { prompt, stagedIds: hist.stagedIds }
  const liveWrapped = wrapLiveRequest(prompt)
  const delivered = await deps.deliverContext(digest, ctx.sessionKey, stagedDirs, { liveRequestBytes: utf8Bytes(liveWrapped) })
  return { prompt: delivered ? liveWrapped + delivered : prompt, stagedIds: hist.stagedIds }
}

async function applyContextDigest(input: {
  mode: Exclude<DigestMode, 'none'>; cfg: PluginConfig; ctx: CallContext; binding: SessionBinding | undefined
  messages: readonly Message[]; lastAssistantIdx: number; prompt: string; stagedDirs: string[]; deps: PromptPlanDeps; accountHome?: string
}): Promise<{ prompt: string; stagedIds: string[]; coveredHistory: boolean }> {
  const { mode, cfg, ctx, binding, messages, lastAssistantIdx, prompt, stagedDirs, deps, accountHome } = input
  if (mode === 'first') {
    const res = await deliverHistorySpan(messages.slice(0, lastAssistantIdx + 1), [], prompt, stagedDirs, cfg, ctx, deps, !ctx.isAux && lastAssistantIdx >= 0)
    return { ...res, coveredHistory: true }
  }
  if (!binding) return { prompt, stagedIds: [], coveredHistory: false }
  const from = Math.min(binding.lastMessageCount, messages.length)
  const span = messages.slice(from, Math.max(from, lastAssistantIdx + 1)).filter((m) => m.role !== 'assistant' || isForeignAssistant(m, binding.conversationId))
  let out = prompt, stagedIds: string[] = [], coveredHistory = false
  if (span.some((m) => m.role === 'assistant')) {
    coveredHistory = true
    const res = await deliverHistorySpan(span, binding.sentImageIds ?? [], out, stagedDirs, cfg, ctx, deps, !ctx.isAux)
    out = res.prompt; stagedIds = res.stagedIds
  }
  const autoResume = !ctx.isAux && isAutoResumeContinuation(messages)
  const subNotice = !ctx.isAux && (binding.interrupted === true || autoResume || (binding.interruptedSubagents?.length ?? 0) > 0)
    ? formatInterruptedSubagentsNotice(mergeInterruptedSubagents(
        binding.interruptedSubagents,
        binding.interrupted === true || autoResume ? scanAliveSubagentsOnDisk(binding.conversationId, accountHome) : undefined,
      ))
    : ''
  if (binding.interrupted === true) {
    const header = autoResume
      ? AUTO_RESUME_CONTINUATION_NOTICE
      : '[the previous turn was interrupted before it finished — do not continue or answer that unfinished work; respond only to the newest request below]'
    out = [header, subNotice, out].filter(Boolean).join('\n\n')
  } else if (subNotice !== '') {
    out = subNotice + '\n\n' + out
  }
  return { prompt: out, stagedIds, coveredHistory }
}
