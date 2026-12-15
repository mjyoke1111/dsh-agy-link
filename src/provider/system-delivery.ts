import { dirname } from 'node:path'
import { defaultContextTransferDir } from './context-delivery.ts'
import { CONTEXT_FILE_TTL_MS, writeContextTransferFile } from './context-transfer-file.ts'
import { trimToUtf8Bytes, utf8Bytes } from './prompt-text.ts'
import { findSdkBlocks, systemPrefix, systemPrefixBudget, type SystemDelta } from './system-budget.ts'

const RE_PARA_SPLIT = /(\n[ \t]*\r?\n)/

function previewWithReference(text: string, pointer: string, room: number): string {
  const half = Math.floor(Math.max(0, room) / 2)
  if (!half) return pointer
  const tail = Buffer.from(text).subarray(-half)
  let start = 0
  while (start < tail.length && (tail[start]! & 0xc0) === 0x80) start++
  return trimToUtf8Bytes(text, half, false) + pointer + tail.toString('utf8', start)
}

async function spillPrefix(
  initial: { system: string; snapshots: string[] },
  budget: number,
  archive: (body: string) => Promise<string>,
): Promise<{ system: string; snapshots: string[] }> {
  let { system, snapshots } = initial
  const size = () => utf8Bytes(systemPrefix(system, snapshots))
  if (size() > budget) {
    for (const block of findSdkBlocks(system)) {
      if (utf8Bytes(block.text) < 1024) break
      const pointer = `[PTC SDK${block.index ? ' — ' + block.index : ''}; read declarations at ${await archive(block.text)}]`
      system = system.replace(block.text, () => pointer)
      if (size() <= budget) break
    }
  }
  if (size() > budget && snapshots.length) snapshots = ['Read the full current snapshots at ' + await archive(snapshots.join('\n\n'))]
  if (size() > budget && system) {
    const paragraphs = system.split(RE_PARA_SPLIT)
    const large = paragraphs.map((text, index) => ({ text, index, bytes: utf8Bytes(text) })).filter((p) => p.bytes > 4096).sort((a, b) => b.bytes - a.bytes)
    for (const p of large.slice(0, 8)) {
      const pointer = `\n[Read the complete system instructions at ${await archive(p.text)}]\n`
      paragraphs[p.index] = previewWithReference(p.text, pointer, Math.max(0, budget - size() + p.bytes - utf8Bytes(pointer)))
      system = paragraphs.join('')
      if (size() <= budget) break
    }
    if (size() > budget) {
      const pointer = `\n[Read the complete system instructions at ${await archive(system)}]\n`
      system = previewWithReference(system, pointer, budget - utf8Bytes(systemPrefix(pointer, snapshots)))
    }
  }
  return { system, snapshots }
}

export async function deliverSystemPrompt(
  delta: SystemDelta, live: string, routing: string, sessionKey: string, stagedDirs: string[], slashBytes: number,
  maxBytes: number, latestUserText?: string, refreshDelta?: SystemDelta,
): Promise<{ prompt: string; expiresAt?: number }> {
  let expiresAt = delta.nextPrefixFilesExpireAt
  if (expiresAt && !stagedDirs.includes(defaultContextTransferDir())) stagedDirs.push(defaultContextTransferDir())
  const archive = async (body: string): Promise<string> => {
    expiresAt ??= Date.now() + CONTEXT_FILE_TTL_MS
    const p = await writeContextTransferFile(sessionKey, body)
    if (!p) throw new Error('Unable to stage the full prompt for agy. Retry after checking the context-transfer directory.')
    const dir = dirname(p)
    if (!stagedDirs.includes(dir)) stagedDirs.push(dir)
    return p
  }
  const fixedBytes = utf8Bytes(routing) + slashBytes
  const archiveLive = async () => 'Read and answer the complete current request in this file:\n' + await archive(live)
  if (utf8Bytes(live) + fixedBytes > maxBytes && latestUserText && latestUserText !== live && live.endsWith(latestUserText)) {
    live = 'Earlier context for this request: ' + await archive(live.slice(0, -latestUserText.length)) + '\n\n' + latestUserText
  }
  if (utf8Bytes(live) + fixedBytes > maxBytes) live = await archiveLive()
  const budget = systemPrefixBudget(maxBytes, live, fixedBytes)
  const { system, snapshots } = await spillPrefix(delta, budget, archive)
  if (refreshDelta) await spillPrefix(refreshDelta, budget, archive)
  const compose = () => routing + [systemPrefix(system, snapshots), live].filter(Boolean).join('\n\n')
  if (utf8Bytes(compose()) + slashBytes > maxBytes) live = await archiveLive()
  const prompt = compose()
  if (utf8Bytes(prompt) + slashBytes > maxBytes) throw new Error('agy prompt framing exceeds the single-message limit')
  return { prompt, expiresAt }
}
