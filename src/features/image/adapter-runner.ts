import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { PROVIDER_ID, type AgyEvent } from '../../common/types.ts'
import type { ImageAgentCall, ImageAgentResult, ImageAgentToolCall } from './types.ts'

export interface AdapterLike { stream: (options: GenerateOptions) => AsyncIterable<StreamChunk> }

function subagentsFrom(ev: AgyEvent): Array<{ conversationId?: string; logUri?: string }> {
  const list = ev.kind === 'step' ? (ev.raw as { subagent_info?: { subagents?: unknown[] } } | undefined)?.subagent_info?.subagents : undefined
  if (!Array.isArray(list)) return []
  return list.map((d) => {
    const o = d as { conversation_id?: unknown; log_uri?: unknown }
    return { ...(typeof o.conversation_id === 'string' ? { conversationId: o.conversation_id } : {}), ...(typeof o.log_uri === 'string' ? { logUri: o.log_uri } : {}) }
  })
}

export async function runViaAdapter(adapter: AdapterLike, call: ImageAgentCall): Promise<ImageAgentResult> {
  const started = Date.now()
  const toolCalls: ImageAgentToolCall[] = [], subagents: Array<{ conversationId?: string; logUri?: string }> = [], textParts: string[] = []
  let responseText = '', conversationId: string | undefined, home: string | undefined, accountId: string | undefined
  let failure: { code?: string; message?: string } | null = null, timedOut = false
  const controller = new AbortController()
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, call.timeoutMs)
  timer.unref?.()
  const signal = call.signal ? AbortSignal.any([call.signal, controller.signal]) : controller.signal

  const options = {
    provider: PROVIDER_ID, model: call.model, ...(call.effort ? { reasoningEffort: call.effort } : {}),
    messages: [{ role: 'user', content: [{ type: 'text', text: call.prompt }], source: { kind: 'user' } }],
    maxTokens: 4096, purpose: 'image', signal, agyImagePrompt: call.prompt, agyPermissionMode: call.permissionMode,
    ...(call.quotaModel !== undefined ? { agyQuotaModel: call.quotaModel } : {}),
    ...(call.excludeAccountIds?.length ? { agyAvoidAccountIds: call.excludeAccountIds } : {}),
    agyOnAccount: (info: { id?: string; home?: string }) => {
      if (accountId !== undefined && typeof info.id === 'string' && info.id !== accountId) {
        toolCalls.length = 0; subagents.length = 0; textParts.length = 0; responseText = ''; conversationId = undefined; failure = null
      }
      if (typeof info.id === 'string') accountId = info.id
      if (typeof info.home === 'string' && info.home) home = info.home
    },
    agyOnEvent: (ev: AgyEvent) => {
      if (ev.kind === 'init' && ev.conversationId !== undefined) conversationId = ev.conversationId
      else if (ev.kind === 'step') {
        if (ev.stepKind === 'text' && ev.text) textParts.push(ev.text)
        if (ev.tool) toolCalls.push({ name: ev.tool.name, ...(ev.tool.args !== undefined ? { args: ev.tool.args } : {}), ...(ev.tool.output !== undefined ? { output: String(ev.tool.output) } : {}), ...(ev.tool.error !== undefined ? { error: ev.tool.error } : {}) })
        subagents.push(...subagentsFrom(ev))
      } else if (ev.kind === 'result') {
        if (ev.conversationId) conversationId = ev.conversationId
        if (ev.response) responseText = ev.response
        const err = (ev.raw as { result?: { error?: unknown } } | undefined)?.result?.error
        if (typeof err === 'string' && err) failure = { message: err }
      }
    },
  } as unknown as GenerateOptions

  try {
    for await (const chunk of adapter.stream(options)) {
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') textParts.push(chunk.text)
      if (chunk.type === 'finish' && (chunk.reason?.kind === 'error' || chunk.reason?.kind === 'aborted')) {
        failure = {
          ...(typeof chunk.reason.failure?.code === 'string' ? { code: chunk.reason.failure.code } : {}),
          ...(typeof chunk.reason.failure?.message === 'string' ? { message: chunk.reason.failure.message } : {}),
        }
      }
    }
  } catch (e) {
    const err = e as { code?: unknown; message?: unknown }
    const message = typeof err.message === 'string' ? err.message : String(e)
    const code = typeof err.code === 'string' ? err.code : /accounts are unavailable|no account/i.test(message) ? 'RATE_LIMIT' : undefined
    failure = { ...(code ? { code } : {}), message }
  } finally { clearTimeout(timer) }

  const base = {
    text: (textParts.join('\n').trim() || responseText).trim(), toolCalls, subagents,
    ...(conversationId !== undefined ? { conversationId } : {}), ...(home !== undefined ? { home } : {}),
    ...(accountId !== undefined ? { accountId } : {}), durationMs: Date.now() - started,
  }
  return failure
    ? { ok: false, ...base, code: timedOut ? 'TIMEOUT' : (failure.code ?? 'AGY_ERROR'), error: timedOut ? `timed out after ${call.timeoutMs}ms` : (failure.message ?? 'image generation failed') }
    : { ok: true, ...base }
}
