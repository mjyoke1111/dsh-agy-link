// Bridge translating agy ACP `ask_question` steps into DSH `ask_user_question` cards.
import type { Message, StreamChunk } from '@deepseek-ai/dsh-llm'
import { toolCallIdOf } from '../provider/continuation.ts'
import { isToolResultMessage, textOf } from '../provider/prompt-text.ts'
import { trailingNonSyntheticMessage } from './dsh-goal.ts'
import { bridgeCall, nextBridgeCallId, type ExcludeUnavailable, type HostToolSupport } from './host-tools.ts'

export const AGY_ASK_TOOL = 'ask_question', ASK_BRIDGE_PREFIX = 'agytc-bridge-ask-'
export interface DshAskQuestion { id: string; question: string; header?: string; options?: { label: string; description?: string }[]; multi_select?: boolean }
export interface AskStepLike { kind: string; stepKind?: string; tool?: { name?: string; args?: unknown }; raw?: unknown }
export type AskContinuation = 'none' | 'pending' | 'skipped' | 'answered'
type AskResult = { kind: 'pending'; message: string } | { kind: 'answers'; answers: { id: string; selected: string[]; custom?: string }[] }

const Q_ID_RE = /^q(\d+)$/
const safeJson = (text: string): unknown => { try { return JSON.parse(text) } catch { return null } }

export function mapAgyQuestions(input: unknown): DshAskQuestion[] | null {
  const raw = input && typeof input === 'object' ? (input as { questions?: unknown }).questions : undefined
  if (!Array.isArray(raw)) return null
  const out: DshAskQuestion[] = []
  raw.forEach((q, i) => {
    if (!q || typeof q !== 'object') return
    const o = q as Record<string, unknown>, question = typeof o.question === 'string' ? o.question.trim() : ''
    if (!question) return
    const heading = [o.header, o.title].find((h): h is string => typeof h === 'string' && h.trim() !== '')
    const options: Array<{ label: string; description?: string }> = []
    if (Array.isArray(o.options)) {
      for (const x of o.options) {
        if (typeof x === 'string' && x.trim()) options.push({ label: x.trim() })
        else if (x && typeof x === 'object') {
          const rec = x as { label?: unknown; description?: unknown }, label = typeof rec.label === 'string' ? rec.label.trim() : ''
          if (!label) continue
          const description = typeof rec.description === 'string' && rec.description.trim() ? rec.description.trim() : undefined
          options.push(description ? { label, description } : { label })
        }
      }
    }
    out.push({ id: `q${i + 1}`, question, ...(heading ? { header: heading.trim() } : {}), ...(options.length ? { options } : {}), ...(o.is_multi_select === true || o.multi_select === true ? { multi_select: true } : {}) })
  })
  return out.length ? out : null
}

export function isAcpAskStep(ev: AskStepLike): boolean {
  if (ev.kind !== 'step' || ev.stepKind !== 'tool' || ev.tool?.name !== AGY_ASK_TOOL) return false
  const u = ev.raw && typeof ev.raw === 'object' ? String((ev.raw as { sessionUpdate?: unknown }).sessionUpdate ?? '') : ''
  return u === 'tool_call' || u === 'tool_call_update'
}

export const trailingAskQuestions = (step: AskStepLike | null | undefined): DshAskQuestion[] | null => step && isAcpAskStep(step) ? mapAgyQuestions(step.tool?.args) : null

export function buildAskUserToolCallBlock(questions: readonly DshAskQuestion[], blockIdx: number, access: ExcludeUnavailable): StreamChunk[] {
  const first = questions[0]?.question ?? '', brief = first.length > 80 ? first.slice(0, 79) + '…' : first
  return [
    { type: 'block-start', index: blockIdx, blockType: 'tool-call' },
    { type: 'block-end', index: blockIdx, block: { type: 'tool-call', id: nextBridgeCallId(ASK_BRIDGE_PREFIX), ...bridgeCall('ask_user_question', { questions }, access, `ask the user: ${brief}`) } },
  ]
}

export function askSynthesisChunks(support: HostToolSupport | undefined, lastToolStep: AskStepLike | null | undefined, blockIdx: number): StreamChunk[] | null {
  const questions = support ? trailingAskQuestions(lastToolStep) : null
  return questions ? buildAskUserToolCallBlock(questions, blockIdx, support === 'run_code' ? 'run_code' : 'direct') : null
}

function parseAskResult(text: string): AskResult | null {
  const parsed = safeJson(text)
  if (!parsed || typeof parsed !== 'object') return null
  const o = parsed as { pending?: unknown; message?: unknown; answers?: unknown }
  if (o.pending === true) return { kind: 'pending', message: typeof o.message === 'string' ? o.message : '' }
  if (!Array.isArray(o.answers)) return null
  return {
    kind: 'answers',
    answers: o.answers.flatMap((a) => {
      if (!a || typeof a !== 'object') return []
      const ans = a as { id?: unknown; selected?: unknown; custom?: unknown }
      return [{ id: typeof ans.id === 'string' ? ans.id : '', selected: Array.isArray(ans.selected) ? ans.selected.filter((x): x is string => typeof x === 'string') : [], ...(typeof ans.custom === 'string' && ans.custom.trim() ? { custom: ans.custom.trim() } : {}) }]
    }),
  }
}

export function classifyAskToolContinuation(messages: readonly Message[]): AskContinuation {
  const trailing = trailingNonSyntheticMessage(messages)
  if (!trailing || !isToolResultMessage(trailing) || !toolCallIdOf(trailing)?.startsWith(ASK_BRIDGE_PREFIX)) return 'none'
  const blocks = (trailing.content as readonly unknown[] | undefined) ?? []
  if (blocks.some((b) => b && typeof b === 'object' && (b as { type?: unknown; isError?: unknown }).type === 'tool-result' && (b as { isError?: unknown }).isError === true)) return 'pending'
  const parsed = parseAskResult(textOf(trailing))
  if (parsed?.kind === 'pending') return 'pending'
  return parsed?.kind === 'answers' && parsed.answers.every((a) => a.selected.length === 0 && a.custom === undefined) ? 'skipped' : 'answered'
}

export function askAnswerPrompt(resultText: string, questions: readonly DshAskQuestion[]): string {
  const parsed = parseAskResult(resultText)
  if (!parsed) return resultText
  if (parsed.kind === 'pending') return parsed.message
  if (parsed.answers.every((a) => a.selected.length === 0 && a.custom === undefined)) return 'User Skipped'
  return parsed.answers.map((a, i) => {
    const byId = Q_ID_RE.exec(a.id), n = byId ? Number(byId[1]) : i + 1
    const question = questions.find((q) => q.id === a.id)?.question ?? `(question ${a.id || n})`
    const answer = [a.selected.join('; '), ...(a.custom !== undefined ? [a.custom] : [])].filter(Boolean).join(' — ')
    return `Q${n}: ${question}\nA${n}: ${answer}`
  }).join('\n\n')
}

function extractQuestionsFromRunCode(code: unknown): unknown {
  if (typeof code !== 'string') return null
  const idx = code.indexOf('ask_user_question(')
  if (idx < 0) return null
  const start = code.indexOf('{', idx), end = code.lastIndexOf('}')
  return start >= 0 && end > start ? ((safeJson(code.slice(start, end + 1)) as { questions?: unknown } | null)?.questions ?? null) : null
}

export function askQuestionsOfCall(callId: string, messages: readonly Message[]): DshAskQuestion[] | null {
  for (const m of messages) {
    for (const raw of ((m.content as readonly unknown[] | undefined) ?? [])) {
      const b = raw as { type?: unknown; id?: unknown; toolCallId?: unknown; tool_call_id?: unknown; arguments?: unknown } | null
      if (!b || b.type !== 'tool-call' || [b.id, b.toolCallId, b.tool_call_id].find((x) => typeof x === 'string') !== callId) continue
      const args = typeof b.arguments === 'string' ? safeJson(b.arguments) : b.arguments
      const direct = (args as { questions?: unknown } | null)?.questions
      const questions = Array.isArray(direct) ? direct : extractQuestionsFromRunCode((args as { code?: unknown } | null)?.code)
      if (!Array.isArray(questions)) return null
      const valid = questions.filter((q) => q && typeof q === 'object' && typeof (q as { question?: unknown }).question === 'string')
      return valid.length > 0 ? (valid as DshAskQuestion[]) : null
    }
  }
  return null
}
