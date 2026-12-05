const READ_TOOLS = new Set(['read_file', 'view_file', 'read', 'open_file', 'view_image', 'read_image'])
export interface CleanedToolOutput { body: string; exitCode?: number; truncated: boolean; fullOutputPath?: string }

const STATUS_LINE = /^(?:created|completed|updated|started|queued|finished)\s+at:\s*\S/i
const EXIT_LINE = /^command exited with code\s+(\d+)\s*\.?$/i
const TIMEOUT_LINE = /^command timed out\b.*$/i
const TRUNCATED_LINE = /^the tool'?s output was truncated due to being too long/i
const TRUNCATED_PATH = /file:\/\/[^\s)]+/i
const PREVIEW_LINE = /^here is a preview\b.*$/i
const OUTPUT_LABEL = /^command output:\s*$/i
const READ_RANGE = /^showing lines?\s+\d+(?:\s*[-–]\s*\d+)?\s+of\s+\d+\s*$/i
const READ_GUTTER = /^(\d+): ?(.*)$/

export function cleanToolOutput(tool: string, text: string): CleanedToolOutput {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  let exitCode: number | undefined, truncated = false, fullOutputPath: string | undefined, i = 0
  for (; i < lines.length; i++) {
    const trimmed = (lines[i] ?? '').trim()
    if (!trimmed || STATUS_LINE.test(trimmed) || PREVIEW_LINE.test(trimmed) || OUTPUT_LABEL.test(trimmed)) continue
    const exit = EXIT_LINE.exec(trimmed)
    if (exit) { const n = Number.parseInt(exit[1] ?? '', 10); exitCode = Number.isFinite(n) ? n : undefined; continue }
    if (TIMEOUT_LINE.test(trimmed)) { exitCode ??= 1; continue }
    if (TRUNCATED_LINE.test(trimmed)) { truncated = true; fullOutputPath = TRUNCATED_PATH.exec(trimmed)?.[0] ?? fullOutputPath; continue }
    if (READ_TOOLS.has(tool) && READ_RANGE.test(trimmed)) continue
    break
  }
  let body = lines.slice(i).join('\n')
  if (READ_TOOLS.has(tool)) body = stripReadGutter(body)
  body = body.replace(/^[\n]+/, '').replace(/[\s\n]+$/, '')
  const notes: string[] = []
  if (exitCode !== undefined && exitCode !== 0) notes.push('[exit code ' + exitCode + ']')
  if (truncated) {
    const where = fullOutputPath ? shortenFullOutputPath(fullOutputPath) : ''
    notes.push(where ? '[output truncated · full log: ' + where + ']' : '[output truncated]')
  }
  if (notes.length > 0) body = body ? body + '\n\n' + notes.join('\n') : notes.join('\n')
  return { body, ...(exitCode !== undefined ? { exitCode } : {}), truncated, ...(fullOutputPath !== undefined ? { fullOutputPath } : {}) }
}

function shortenFullOutputPath(uri: string): string {
  const bare = uri.replace(/^file:\/\/\/?/, '').replace(/[.,;:]+$/, '')
  const steps = /\.system_generated[\\/](.+)$/i.exec(bare)
  return steps?.[1] ? steps[1].replace(/\\/g, '/') : bare.split(/[\\/]/).slice(-2).join('/')
}

export function stripReadGutter(body: string): string {
  const lines = body.split('\n')
  const start = lines.findIndex((l) => l.trim() !== '')
  if (start < 0) return body
  const first = READ_GUTTER.exec(lines[start] ?? '')
  let expect = first ? Number.parseInt(first[1] ?? '', 10) : NaN
  if (!Number.isFinite(expect) || expect < 1) return body
  const out = lines.slice()
  let stripped = 0
  for (let i = start; i < out.length; i++) {
    const line = out[i] ?? ''
    if (!line.trim()) continue
    const m = READ_GUTTER.exec(line)
    if (!m || Number.parseInt(m[1] ?? '', 10) !== expect) break
    out[i] = m[2] ?? ''; expect++; stripped++
  }
  return stripped >= 3 ? out.join('\n') : body
}

export const isEnvelopeOnly = (text: string): boolean => cleanToolOutput('', text).body === ''
