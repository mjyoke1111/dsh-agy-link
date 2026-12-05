import { readFile, stat } from 'node:fs/promises'
import { cleanToolOutput } from '../../common/tool-output.ts'
import { isSensitivePath } from '../../common/sensitive-paths.ts'
import { readFullToolResult } from '../../host/agy-db.ts'
import type { RunRecording } from '../../host/recording.ts'

const MAX_RECOVERED_CHARS = 12_000
const MAX_FILE_BYTES = 2 * 1024 * 1024
const RE_TRAIL_WS = /\s+$/
const RECOVERY_TOOLS = new Set([
  'read_file', 'view_file', 'read', 'open_file', 'view_image', 'read_image',
  'list_dir', 'ls', 'find_by_name', 'glob', 'search_file_content', 'grep_search', 'read_url_content',
])
const FILE_READ_TOOLS = new Set(['read_file', 'view_file', 'open_file', 'read'])
const PATH_KEYS = ['Path', 'path', 'File', 'file', 'file_path', 'filePath', 'TargetFile', 'target_file', 'AbsolutePath']

const capRecovered = (body: string): string =>
  body.length > MAX_RECOVERED_CHARS ? `${body.slice(0, MAX_RECOVERED_CHARS)}\n… (+${body.length - MAX_RECOVERED_CHARS} chars)` : body

function pathFromArgs(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null
  const o = input as Record<string, unknown>
  for (const k of PATH_KEYS) { const v = o[k]; if (typeof v === 'string' && v.trim()) return v.trim() }
  return null
}

export function shouldRecoverResult(tool: string, output: string): boolean {
  return output.trim() === '' && (RECOVERY_TOOLS.has(tool) || tool === '')
}

export function isSensitiveReadPath(args: unknown): boolean {
  const p = pathFromArgs(args)
  return p !== null && isSensitivePath(p)
}

export function canRecoverFromFile(tool: string): boolean { return FILE_READ_TOOLS.has(tool) }

export async function recoverFromFile(tool: string, input: unknown): Promise<string | null> {
  if (!FILE_READ_TOOLS.has(tool)) return null
  const p = pathFromArgs(input)
  if (!p || isSensitivePath(p)) return null
  try {
    const st = await stat(p)
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return null
    const text = await readFile(p, 'utf8')
    if (text.includes('\u0000') || text.trim() === '') return null
    return capRecovered(text.replace(RE_TRAIL_WS, ''))
  } catch { return null }
}

export async function recoverRecordedResult(rec: RunRecording, step: number, tool: string): Promise<string | null> {
  if (!rec.conversationId) return null
  const ev = rec.eventAt(step)
  if (!ev || ev.kind !== 'step') return null
  const stepIdx = Number.parseInt(ev.stepKey, 10)
  if (!Number.isFinite(stepIdx) || stepIdx < 0) return null
  let text: string | null = null
  try { text = await readFullToolResult(rec.conversationId, stepIdx, rec.accountHome) } catch { return null }
  if (!text || text.trim() === '') return null
  const body = cleanToolOutput(tool, text).body
  return body ? capRecovered(body) : null
}

export async function recoverStepOutput(rec: RunRecording, step: number, tool: string, args: unknown, current: string): Promise<string> {
  if (current.trim() !== '' || isSensitiveReadPath(args)) return current
  const recovered = await recoverRecordedResult(rec, step, tool)
  if (recovered !== null) return recovered
  return canRecoverFromFile(tool) ? ((await recoverFromFile(tool, args)) ?? current) : current
}
