import { parseChecklistMarkdown, parseChecklistSteps } from '../../../common/checklist.ts'
import type { CachedStep } from './schema.ts'

const MAX_RESULT_TEXT_CHARS = 200_000
const TOOL_KEYS = [
  'TargetFile', 'TargetContent', 'ReplacementContent', 'CodeContent', 'CommandLine',
  'AbsolutePath', 'Query', 'Pattern', 'DirectoryPath', 'steps', 'Steps', 'focus', 'Focus',
]

function readVarint(b: Buffer, offset: number): { val: number; next: number } | null {
  if (!Number.isInteger(offset) || offset < 0 || offset >= b.length) return null
  let val = 0, shift = 0, pos = offset
  while (pos < b.length) {
    const byte = b[pos++]!
    val += (byte & 0x7f) * 2 ** shift
    if (!Number.isSafeInteger(val)) return null
    shift += 7
    if ((byte & 0x80) === 0) return { val, next: pos }
    if (shift > 35) return null
  }
  return null
}

function forEachProtoField(buf: Buffer, onField: (fieldNum: number, slice: Buffer) => boolean | void): void {
  let pos = 0
  while (pos < buf.length) {
    const res = readVarint(buf, pos)
    if (res === null) break
    pos = res.next
    const wire = res.val & 0x7
    if (wire === 2) {
      const lenRes = readVarint(buf, pos)
      if (lenRes === null || lenRes.val < 0 || lenRes.val > buf.length - lenRes.next) break
      const slice = buf.subarray(lenRes.next, lenRes.next + lenRes.val)
      pos = lenRes.next + lenRes.val
      if (onField(Math.floor(res.val / 8), slice) === true) break
    } else if (wire === 0) {
      const vRes = readVarint(buf, pos)
      if (vRes === null) break
      pos = vRes.next
    } else if (wire === 1) pos += 8
    else if (wire === 5) pos += 4
    else break
  }
}

function walkThoughts(buf: Buffer, depth: number, onThought: (str: string) => void): void {
  if (depth > 3) return
  forEachProtoField(buf, (fieldNum, slice) => {
    if (fieldNum === 20) {
      forEachProtoField(slice, (subField, subSlice) => {
        if (subField === 3) {
          const str = subSlice.toString('utf8')
          if (str.trim() !== '') onThought(str)
        }
      })
    }
    if (slice.length >= 8 && slice.length < 200_000) walkThoughts(slice, depth + 1, onThought)
  })
}

export function extractStepThoughts(payload: Buffer): string | null {
  const thoughts: string[] = []
  const actionCandidates: string[] = []
  walkThoughts(payload, 0, (str) => {
    const t = str.trim()
    if (!t || /^SYSTEM ROLE/i.test(t) || t.startsWith('/plan ') || t.includes('<PLAN>The user is requesting that you think')) return
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t) || /^bot-|^call_/.test(t)) return
    if (t.startsWith('{') || t.startsWith('[')) {
      try {
        const obj = JSON.parse(t) as Record<string, unknown>
        const line = [typeof obj.toolAction === 'string' ? obj.toolAction.trim() : '', typeof obj.toolSummary === 'string' ? obj.toolSummary.trim() : ''].filter(Boolean).join(' — ')
        if (line !== '') actionCandidates.push(line)
      } catch {}
      return
    }
    thoughts.push(t)
  })
  if (thoughts.length > 0) {
    const res = thoughts.join('\n').trim()
    if (res !== '') return res
  }
  if (payload.includes('toolAction') || payload.includes('toolSummary')) {
    const full = payload.toString('utf8')
    const act = /"toolAction"\s*:\s*"([^"]{3,200})"/.exec(full)?.[1] ?? ''
    const sum = /"toolSummary"\s*:\s*"([^"]{3,200})"/.exec(full)?.[1] ?? ''
    const line = [act, sum].filter(Boolean).join(' — ')
    if (line !== '') actionCandidates.push(line)
  }
  return actionCandidates[0] ?? null
}

function collectChecklistStrings(buf: Buffer, depth: number, out: string[]): void {
  if (depth > 4) return
  forEachProtoField(buf, (_f, slice) => {
    if (slice.includes('- [')) out.push(slice.toString('utf8'))
    if (slice.length >= 8 && slice.length < 200_000) collectChecklistStrings(slice, depth + 1, out)
  })
}

function extractChecklistMarkdown(payload: Buffer): string | null {
  if (!payload.includes('- [')) return null
  const candidates: string[] = []
  collectChecklistStrings(payload, 0, candidates)
  for (const c of candidates) if (parseChecklistMarkdown(c).length > 0) return c.trim()
  const m = /(- \[(?: |x|X|>|\/|-|!)\] [^\r\n\u0000-\u0008\u000b-\u001f]+(?:\r?\n- \[(?: |x|X|>|\/|-|!)\] [^\r\n\u0000-\u0008\u000b-\u001f]+)*)/.exec(payload.toString('utf8'))
  return m?.[1]?.trim() ?? null
}

function scanFallbackJson(payload: Buffer): CachedStep | null {
  let pos = 0, bestObj: Record<string, unknown> | null = null, bestKeyCount = 0
  while (pos < payload.length) {
    const nextBrace = payload.indexOf(0x7b, pos)
    if (nextBrace === -1) break
    pos = nextBrace + 1
    const sample = payload.subarray(nextBrace, Math.min(payload.length, nextBrace + 200)).toString('utf8')
    if (!TOOL_KEYS.some((k) => sample.includes(k))) continue
    let brace = 0, inStr = false, esc = false, end = -1
    const limit = Math.min(payload.length, nextBrace + 200_000)
    for (let j = nextBrace; j < limit; j++) {
      const b = payload[j]!
      if (esc) { esc = false; continue }
      if (b === 0x5c) { esc = true; continue }
      if (b === 0x22) { inStr = !inStr; continue }
      if (!inStr) {
        if (b === 0x7b) brace++
        else if (b === 0x7d && --brace === 0) { end = j + 1; break }
      }
    }
    if (end > nextBrace) {
      try {
        const obj = JSON.parse(payload.subarray(nextBrace, end).toString('utf8')) as unknown
        if (typeof obj === 'object' && obj !== null && !Array.isArray(obj)) {
          const rec = obj as Record<string, unknown>
          const count = Object.keys(rec).length
          if (count > bestKeyCount) { bestObj = rec; bestKeyCount = count }
        }
      } catch {}
      pos = end
    }
  }
  return bestObj ? { name: typeof bestObj.tool === 'string' ? bestObj.tool : '', args: bestObj } : null
}

export function extractToolInfo(payload: Buffer): CachedStep | null {
  for (let i = 0; i < payload.length - 8; i++) {
    if (payload[i] !== 0x12) continue
    const nameLen = payload[i + 1]!
    if (nameLen < 2 || nameLen > 64 || i + 2 + nameLen >= payload.length || payload[i + 2 + nameLen] !== 0x1a) continue
    const nameStr = payload.subarray(i + 2, i + 2 + nameLen).toString('utf8')
    if (!/^[a-zA-Z0-9_]+$/.test(nameStr)) continue
    const lenRes = readVarint(payload, i + 3 + nameLen)
    if (lenRes === null || lenRes.val <= 1 || lenRes.next + lenRes.val > payload.length) continue
    const jsonSlice = payload.subarray(lenRes.next, lenRes.next + lenRes.val)
    if (jsonSlice[0] !== 0x7b) continue
    try {
      const obj = JSON.parse(jsonSlice.toString('utf8')) as unknown
      if (typeof obj === 'object' && obj !== null && !Array.isArray(obj)) {
        const rec = obj as Record<string, unknown>
        if (nameStr === 'update_steps' && parseChecklistSteps(rec).length === 0) {
          const md = extractChecklistMarkdown(payload)
          const steps = md ? parseChecklistMarkdown(md) : []
          if (md && steps.length > 0) return { name: nameStr, args: { ...rec, steps, markdown: md } }
        }
        return { name: nameStr, args: rec }
      }
    } catch {}
  }
  const fallback = scanFallbackJson(payload)
  if (fallback !== null) return fallback
  if (payload.includes('update_steps')) {
    const md = extractChecklistMarkdown(payload)
    const steps = md ? parseChecklistMarkdown(md) : []
    if (md && steps.length > 0) return { name: 'update_steps', args: { steps, markdown: md } }
  }
  return null
}

function findDelimitedField(buf: Buffer, target: number): Buffer | null {
  let found: Buffer | null = null
  forEachProtoField(buf, (field, slice) => { if (field === target) { found = slice; return true } })
  return found
}

export function extractToolResultText(payload: Buffer): string | null {
  if (payload.length < 16) return null
  const container = findDelimitedField(payload, 140)
  const result = container ? findDelimitedField(container, 2) : null
  const textBuf = result ? findDelimitedField(result, 1) : null
  if (!textBuf || textBuf.length === 0) return null
  const text = textBuf.toString('utf8')
  if (text.trim() === '') return null
  return text.length > MAX_RESULT_TEXT_CHARS ? text.slice(0, MAX_RESULT_TEXT_CHARS) : text
}
