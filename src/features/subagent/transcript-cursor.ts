import { StringDecoder } from 'node:string_decoder'
import { readTailDelta, statSafe } from '../../common/fast-io.ts'

export interface TranscriptCursor { offset: number; decoder: StringDecoder; rest: string; lastOffset?: number; mtimeMs?: number; size?: number }

export const createTranscriptCursor = (offset = 0): TranscriptCursor => ({ offset, decoder: new StringDecoder('utf8'), rest: '' })

export function fileSizeOrZero(logPath: string): number {
  const st = statSafe(logPath)
  return st?.isFile() ? st.size : 0
}

export function readTranscriptDelta(logPath: string, cursor: TranscriptCursor): string[] {
  const st = statSafe(logPath)
  if (!st?.isFile() || (cursor.offset === cursor.lastOffset && st.size === cursor.size && st.mtimeMs === cursor.mtimeMs)) return []
  if (st.size < cursor.offset) cursor.offset = 0
  if (st.size === cursor.offset) { cursor.lastOffset = cursor.offset; cursor.mtimeMs = st.mtimeMs; cursor.size = st.size; return [] }
  const from = cursor.offset
  const delta = readTailDelta(logPath, from)
  if (!delta) return []
  cursor.mtimeMs = delta.mtimeMs; cursor.size = delta.size
  const lastNl = delta.text.lastIndexOf('\n')
  if (lastNl < 0) { cursor.lastOffset = cursor.offset; return [] }
  const complete = delta.text.slice(0, lastNl + 1)
  cursor.offset = (delta.size < from ? 0 : from) + Buffer.byteLength(complete, 'utf8')
  cursor.lastOffset = cursor.offset
  const lines: string[] = []
  for (let start = 0, nl = complete.indexOf('\n'); nl >= 0; start = nl + 1, nl = complete.indexOf('\n', start)) {
    const line = complete.slice(start, nl).trim()
    if (line !== '') lines.push(line)
  }
  return lines
}
