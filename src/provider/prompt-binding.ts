import type { Message } from '@deepseek-ai/dsh-llm'
import type { CompactionNotice } from '../common/compaction.ts'
import type { ManagedAccount } from '../common/pool-types.ts'
import type { PluginConfig } from '../common/types.ts'
import type { SessionBinding, SessionStore } from '../host/sessions.ts'
import type { ImageRefLike } from '../host/media.ts'
import { resolveModelSlug } from '../host/models.ts'
import type { CallContext } from './call-context.ts'
import type { DeliverContextOptions } from './context-delivery.ts'
import { textOf } from './prompt-text.ts'
import { clearStaleFamilyModelBindings } from './stale-model-bindings.ts'

export interface ActiveRunView { isSettled: boolean; conversationId: string | null; accountHome?: string }

export interface PromptPlanDeps {
  store: SessionStore
  readImage?: (ref: ImageRefLike) => Promise<Uint8Array | null>
  getActiveRun: (sessionKey: string) => ActiveRunView | undefined
  recentlyCompactedSessions: Map<string, number>
  deliverContext: (digest: string, sessionKey: string, extraAddDirs: string[], opts?: DeliverContextOptions) => Promise<string>
}

export interface ResolvedPromptBinding {
  binding: SessionBinding | undefined
  compactionNotice: CompactionNotice | undefined
  foreignOneShot?: boolean
}

export interface ResolveBindingInput {
  cfg: PluginConfig; ctx: CallContext; account: ManagedAccount | undefined; activeModel: string; currentModel: string
  persistBinding: boolean; bindingKey: string; sessionAccountKey: string; messages: readonly Message[]
  lastAssistantIdx: number; deps: PromptPlanDeps
}

export interface CompactionSurface { chars: number; key?: string }

const COMPACTION_ARTIFACT_RE = /<compacted-summary>|compact-checkpoint/i
const COMPACTION_TAG_RE = /<compacted-summary>/i
const COMPACTION_EXTRACT_RE = /<compacted-summary>([\s\S]*?)<\/compacted-summary>/i

function isForeignOneShot(messages: readonly Message[], binding: SessionBinding): boolean {
  if (messages.length !== 1 || binding.lastMessageCount < 4) return false
  const only = messages[0] as { role?: unknown; id?: unknown; source?: unknown } | undefined
  return only?.role === 'user' && only.id === undefined && only.source === undefined
}

function messageText(m: unknown): string {
  const c = (m as { content?: unknown }).content
  if (typeof c === 'string') return c
  if (!Array.isArray(c)) return ''
  let out = ''
  for (const b of c) if (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string') out += (b as { text: string }).text
  return out
}

export function compactionSurface(messages: readonly Message[]): CompactionSurface {
  let chars = 0, key: string | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (!m) continue
    const text = messageText(m)
    chars += text.length
    if (key === undefined && COMPACTION_ARTIFACT_RE.test(text)) {
      const id = (m as { id?: unknown }).id
      key = `${typeof id === 'string' ? id : '#' + i}:${text.length}`
    }
  }
  return key === undefined ? { chars } : { chars, key }
}

function detectCompaction(binding: SessionBinding, messages: readonly Message[]): boolean {
  const surface = compactionSurface(messages)
  if (binding.lastCompactionKey !== undefined && surface.key !== undefined && binding.lastCompactionKey !== surface.key) return true
  const before = binding.lastSurfaceChars
  if (typeof before === 'number' && before >= 4_000 && before - surface.chars >= 400 && surface.chars < before * 0.92) return true
  return (messages.length <= 4 && binding.lastMessageCount >= 5) ||
    (binding.lastMessageCount > 10 && messages.length < Math.floor(binding.lastMessageCount * 0.8)) ||
    (binding.lastMessageCount <= 10 && messages.length < binding.lastMessageCount - 2)
}

export function bindingWatermarks(messages: readonly Message[], binding: SessionBinding | undefined): Pick<SessionBinding, 'lastSurfaceChars' | 'lastCompactionKey'> {
  const surface = compactionSurface(messages)
  return { lastSurfaceChars: surface.chars, lastCompactionKey: surface.key ?? binding?.lastCompactionKey }
}

const hasCompactionArtifact = (messages: readonly Message[]): boolean =>
  messages.some((m) => { const r = (m as { role?: string }).role; return (r !== undefined && r !== 'user') || COMPACTION_TAG_RE.test(messageText(m)) })

export function resolvePromptBinding(input: ResolveBindingInput): ResolvedPromptBinding {
  const { cfg, ctx, account, activeModel, currentModel, persistBinding, bindingKey, sessionAccountKey, messages, lastAssistantIdx, deps } = input
  if (!persistBinding) return { binding: undefined, compactionNotice: undefined }
  const { sessionKey, isAux } = ctx
  let binding = sessionAccountKey !== '' ? deps.store.get(sessionAccountKey) : undefined
  if (binding === undefined && bindingKey !== '') {
    binding = deps.store.get(bindingKey)
    if (binding === undefined && account === undefined) {
      for (const [k, b] of Object.entries(deps.store.all())) { if (k.startsWith(`${bindingKey}:`)) { binding = b; break } }
    }
  }
  if (binding !== undefined && isForeignOneShot(messages, binding)) return { binding: undefined, compactionNotice: undefined, foreignOneShot: true }
  if (binding === undefined && !isAux && sessionKey !== '') {
    const live = deps.getActiveRun(sessionKey)
    const liveCid = live && !live.isSettled && (live.accountHome ?? '') === (account?.dir ?? '') ? live.conversationId : null
    if (liveCid) {
      binding = { conversationId: liveCid, lastMessageCount: Math.max(0, lastAssistantIdx + 1), updatedAt: Date.now(), model: activeModel || cfg.defaultModel }
    }
  }
  if (binding?.model && resolveModelSlug(binding.model) !== resolveModelSlug(currentModel)) {
    if (sessionAccountKey !== '') deps.store.delete(sessionAccountKey)
    clearStaleFamilyModelBindings(deps.store, bindingKey, currentModel, account)
    binding = undefined
  }
  const lastCompactedAt = sessionKey ? deps.recentlyCompactedSessions.get(sessionKey) : undefined
  const now = Date.now()
  let compactionNotice: CompactionNotice | undefined
  if (binding !== undefined && hasCompactionArtifact(messages) && (!lastCompactedAt || now - lastCompactedAt > 60_000) && detectCompaction(binding, messages)) {
    const beforeTokens = typeof binding.lastInputTokens === 'number' && binding.lastInputTokens > 0 ? binding.lastInputTokens : Math.round(binding.lastMessageCount * 750)
    let summary: string | undefined
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i] ? COMPACTION_EXTRACT_RE.exec(textOf(messages[i]!)) : null
      if (m?.[1]) { summary = m[1].trim(); break }
    }
    compactionNotice = { beforeTokens, afterTokens: 0, items: Math.max(1, binding.lastMessageCount - messages.length), ...(summary ? { summary } : {}) }
    if (sessionKey) {
      deps.recentlyCompactedSessions.set(sessionKey, now)
      if (deps.recentlyCompactedSessions.size > 200) {
        for (const [k, t] of deps.recentlyCompactedSessions) if (now - t > 120_000) deps.recentlyCompactedSessions.delete(k)
      }
      for (const k of Object.keys(deps.store.all())) if (k === sessionKey || k.startsWith(sessionKey + ':')) deps.store.delete(k)
    } else if (sessionAccountKey !== '') deps.store.delete(sessionAccountKey)
    binding = undefined
  }
  return { binding, compactionNotice }
}
