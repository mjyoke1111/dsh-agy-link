import type { ReadableRecordingLike } from './background-types.ts'

const MAX_ANNOUNCEMENT_CHARS = 320
const MAX_STRUCTURED_ANNOUNCEMENT_CHARS = 800
const IN_PROGRESS_PATTERNS: readonly RegExp[] = [
  /正在(?:运行|执行|跑|抓|截|生成|构建|编译|测试|等待|处理|扫描|加载|启动|渲染|录制)/,
  /(?:完成|结束|跑完|执行完|抓完|截完|生成完)(?:后|之后)?\s*(?:立即|马上|随后|随即|就)\s*(?:审|看|汇报|报告|反馈|更新|给出|继续|处理)/,
  /稍后\s*(?:会|将)?\s*(?:给出|汇报|报告|反馈|更新|处理|通知)/,
  /(?:等待|等)(?:其|任务|命令|结果|后台任务)?\s*完成(?:后|之后|再)/,
  /\b(?:is|are|now|currently)\s+(?:running|capturing|rendering|building|executing)\b/i,
  /\b(?:will|I'll)\s+(?:report|follow\s?up|update|check)\b[^.]{0,40}\b(?:once|after|when it)\b/i,
  /\bonce (?:it|that|this|the \w+)\s+(?:finishes|completes|is done)\b/i,
]
const REPORT_SHAPE_RE = /(?:^|\n)\s*(?:#{1,6}\s|[-*]\s|```|\d+\.\s)/
const CONCLUDING_HEADING_RE = /(?:^|\n)\s*#{1,6}\s*(?:结论|总结|验收结果|修复完成|summary|conclusion|results?|final\s+report)\b/i
const STRUCTURED_COMPLETION_RE = /(?:全部(?:修好|完成|通过)|均已(?:完成|修复|通过)|已(?:提交|推送|发布)|tests?\s+passed|all\s+(?:done|fixed|passed|completed))/i
const stripMarkdownLine = (line: string): string => line.trim().replace(/^(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s+)/, '').trim()

export function isInProgressAnnouncement(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed || trimmed.includes('```')) return false
  if (!REPORT_SHAPE_RE.test(trimmed)) return trimmed.length <= MAX_ANNOUNCEMENT_CHARS && IN_PROGRESS_PATTERNS.some((re) => re.test(trimmed))
  if (trimmed.length > MAX_STRUCTURED_ANNOUNCEMENT_CHARS || CONCLUDING_HEADING_RE.test(trimmed)) return false
  const lines = trimmed.split(/\r?\n/).map(stripMarkdownLine).filter(Boolean)
  if (!lines.length || STRUCTURED_COMPLETION_RE.test(lines[lines.length - 1]!)) return false
  const tail = lines.slice(-2).join(' ')
  return IN_PROGRESS_PATTERNS.some((re) => re.test(tail))
}

export function finalAssistantText(rec: ReadableRecordingLike): string {
  const parts: string[] = []
  for (let i = rec.length - 1; i >= 0 && parts.length < 20; i--) {
    const ev = rec.eventAt(i)
    if (!ev || ev.kind !== 'step' || ev.stepKind !== 'text') break
    if (typeof ev.text === 'string' && ev.text !== '') parts.push(ev.text)
  }
  return parts.length ? parts.reverse().join('') : ''
}

export function hasToolActivity(rec: ReadableRecordingLike): boolean {
  for (let i = 0; i < rec.length; i++) {
    const ev = rec.eventAt(i)
    if (ev?.kind === 'step' && ev.stepKind === 'tool' && ev.tool !== undefined) return true
  }
  return false
}

export function buildAnnouncementNudgeText(announcement: string, clips = 200): string {
  const quoted = announcement.replace(/\r/g, '').replace(/\s+/g, ' ').trim()
  const shown = quoted.length <= clips ? quoted : quoted.slice(0, clips) + '…'
  return [
    '[Continue · dsh-agy-link]',
    'Your previous message ended the turn with a status announcement instead of a result:',
    '', '> ' + shown, '',
    'Nothing was left running, so the promised follow-up never happened and the user is waiting.',
    'Do the work NOW in this turn: execute the tool calls (command / capture / build / edit) you just announced,',
    'read their real output, and answer with the result. Do not repeat the announcement, and do not end the turn',
    'again before the promised step has actually run and been verified.',
    'If the action is genuinely impossible, say exactly why and stop — but never answer "still running" alone.',
  ].join('\n')
}
