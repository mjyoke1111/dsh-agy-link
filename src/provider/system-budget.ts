import { createHash } from 'node:crypto'
import type { Message } from '@deepseek-ai/dsh-llm'
import type { SessionBinding } from '../host/sessions.ts'
import { cloakPromptText } from './prompt-cloak.ts'
import { snapshotSource, textOf, utf8Bytes } from './prompt-text.ts'

export interface SystemWatermarks {
  nextSystemHash?: string; nextSnapshotHashes?: Record<string, string>; nextPrefixFilesExpireAt?: number
}
export interface SystemDelta extends SystemWatermarks { system: string; snapshots: string[] }

const RE_SDK_DECL = /^\s*(?:declare\s+(?:namespace\s+tools\b|const\s+tools\s*:)|interface\s+ToolArgsMap\b)/m
const RE_SDK_BLOCK = new RegExp([
  /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*\r?$/.source,
  /^declare\s+(?:namespace\s+tools\s*|const\s+tools\s*:\s*)\{(?:[^\n]*\};?[ \t]*\r?$|[^\n]*\n[\s\S]*?^\};?[ \t]*\r?$)/.source,
  /^#{1,6} (?:Available tools|Tool list|tools:sdk)[ \t]*\r?\n(?:[ \t]*\r?\n)*(?:(?:[-*] |[ \t]+)\S[^\n]*(?:\r?\n|$))+/.source,
].join('|'), 'gmi')
const RE_SDK_LIST_MEMBER = /^[-*] `?([\w$.-]+)/gm
const RE_SDK_CODE_MEMBER = /^(?: {2}|\t)(?:(?:export )?(?:function|const) )?(?:"([^"\n]+)"|([\w$-]+))\s*[:(]/gm

const hash = (text: string): string => createHash('sha256').update(text).digest('hex')

export function plannedWatermarks({ nextSystemHash, nextSnapshotHashes, nextPrefixFilesExpireAt }: SystemWatermarks): SystemWatermarks {
  return { nextSystemHash, nextSnapshotHashes, nextPrefixFilesExpireAt }
}

export function confirmedPrefix(binding: SessionBinding | undefined, conversationId: string) {
  if (binding?.conversationId !== conversationId) return {}
  const { sentSystemHash, sentSnapshotHashes, prefixFilesExpireAt } = binding
  return { sentSystemHash, sentSnapshotHashes, prefixFilesExpireAt }
}

export function collectEffectiveSystem(messages: readonly Message[]): string {
  const parts: string[] = []
  for (const m of messages) {
    if (m.role !== 'system') continue
    if ((m.source as { reset?: boolean } | undefined)?.reset === true) parts.length = 0
    const text = textOf(m)
    if (text !== '') parts.push(text)
  }
  return parts.join('\n\n')
}

export function systemDelta(
  rawSystem: string | undefined, messages: readonly Message[], cloak: boolean, includeSnapshots: boolean, binding?: SessionBinding,
): SystemDelta {
  const system = cloakPromptText(rawSystem ?? collectEffectiveSystem(messages), cloak)
  const nextSystemHash = hash(system)
  const latest = new Map<string, Message>()
  if (includeSnapshots) {
    for (const m of messages) { const k = snapshotSource(m); if (k) latest.set(k, m) }
  }
  const hashes: Array<[string, string]> = [], snapshots: string[] = []
  for (const [key, m] of latest) {
    const text = cloakPromptText(textOf(m), cloak), digest = hash(text)
    hashes.push([key, digest])
    if (binding?.sentSnapshotHashes?.[key] !== digest) snapshots.push(text)
  }
  return {
    system: binding?.sentSystemHash === nextSystemHash ? '' : system,
    snapshots, nextSystemHash, nextSnapshotHashes: Object.fromEntries(hashes.slice(-32)),
  }
}

export function systemPrefixBudget(maxBytes: number, live: string, fixedBytes: number): number {
  return Math.max(0, maxBytes - utf8Bytes(live) - fixedBytes - 2_000)
}

export function systemPrefix(system: string, snapshots: string[]): string {
  return [
    system && 'System instructions:\n' + system,
    snapshots.length && 'Current DSH context (supersedes previous snapshots):\n' + snapshots.join('\n\n'),
  ].filter(Boolean).join('\n\n')
}

export function findSdkBlocks(system: string): Array<{ text: string; index: string }> {
  const blocks: Array<{ text: string; index: string }> = []
  for (const match of system.matchAll(RE_SDK_BLOCK)) {
    const text = match[0], list = text.charCodeAt(0) === 35
    if (!list && !RE_SDK_DECL.test(text)) continue
    const names = new Set<string>()
    for (const m of text.matchAll(list ? RE_SDK_LIST_MEMBER : RE_SDK_CODE_MEMBER)) {
      names.add((m[1] ?? m[2])!)
      if (names.size === 32) break
    }
    blocks.push({ text, index: [...names].join(', ').slice(0, 600) })
  }
  return blocks.sort((a, b) => utf8Bytes(b.text) - utf8Bytes(a.text))
}
