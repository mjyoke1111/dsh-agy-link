import { Err } from '../common/types.ts'
import type { AttemptFailure } from './failure.ts'

const NOISE = /file_watcher\.go|skipping empty or temp file|http_helpers\.go:748\] URL:/
const RE_BARE_EXIT = /^agy exited with code -?\d+$/

export function agyLogTailText(text: string, maxLines = 12, maxChars = 900): string {
  if (typeof text !== 'string' || !text) return ''
  const lines = text.split('\n').map((l) => l.trimEnd()).filter((l) => l !== '' && !NOISE.test(l))
  if (lines.length === 0) return ''
  const tail = lines.slice(-maxLines).join(' | ')
  return tail.length > maxChars ? '…' + tail.slice(-maxChars) : tail
}

export function withRunLogTail(failure: AttemptFailure | null, runLogText: string): AttemptFailure | null {
  if (!failure || failure.code !== Err.PROCESS_EXIT || !RE_BARE_EXIT.test(failure.message)) return failure
  const tail = agyLogTailText(runLogText)
  return tail ? { ...failure, message: `${failure.message}: [agy log tail] ${tail}` } : failure
}
