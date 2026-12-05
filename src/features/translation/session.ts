import { TRANSLATION_RECORD_TYPE, type SessionEventLike, type TranslationSessionLike, type TurnAnswer } from './types.ts'

const asRec = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {})
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const nonEmptyStr = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)
const clip = (text: string, max: number): string => { const f = text.replace(/\s+/g, ' ').trim(); return f.length <= max ? f : f.slice(0, max) + '…' }

export function sessionEvents(session: TranslationSessionLike | undefined): readonly SessionEventLike[] {
  if (!session) return []
  for (const fn of [session.snapshotEvents, session.ownEvents]) {
    if (typeof fn === 'function') {
      try { const list = fn.call(session); if (Array.isArray(list) && list.length > 0) return list } catch {}
    }
  }
  if (Array.isArray(session.log) && session.log.length > 0) return session.log
  if (Array.isArray(session.events) && session.events.length > 0) return session.events
  return Array.isArray(session.log) ? session.log : Array.isArray(session.events) ? session.events : []
}

export function completedTurns(events: readonly SessionEventLike[]): number[] {
  const turns: number[] = []
  for (const ev of events) {
    if (ev.type !== 'turn/end') continue
    const d = asRec(ev.data)
    if (asRec(d.reason).kind === 'completed') { const t = num(d.turn); if (t !== undefined) turns.push(t) }
  }
  return turns
}

export function lastCompletedTurn(events: readonly SessionEventLike[]): number | null {
  const turns = completedTurns(events)
  return turns.length ? turns[turns.length - 1]! : null
}

export function isTurnRunning(events: readonly SessionEventLike[], turn: number): boolean {
  let started = false
  for (const ev of events) {
    const t = num(asRec(ev.data).turn)
    if (ev.type === 'turn/start' && t === turn) started = true
    if (ev.type === 'turn/end' && t === turn) return false
  }
  return started
}

function messageText(ev: SessionEventLike, trimBlocks: boolean): string {
  const content = asRec(asRec(ev.data).message).content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const b of content) {
    const r = asRec(b)
    if (r.type === 'text' && typeof r.text === 'string' && (!trimBlocks || r.text.trim() !== '')) parts.push(r.text)
  }
  return trimBlocks ? parts.join('\n').trim() : parts.join('\n')
}

const sourceModelOf = (ev: SessionEventLike): string | undefined => nonEmptyStr(asRec(asRec(asRec(ev.data).message).source).model)
const messageIdOf = (ev: SessionEventLike): string | undefined => {
  const d = asRec(ev.data)
  return nonEmptyStr(asRec(d.message).id) ?? nonEmptyStr(d.id) ?? nonEmptyStr(d.messageId) ?? nonEmptyStr((ev as unknown as Record<string, unknown>).id)
}

export function finalAnswerOfTurn(events: readonly SessionEventLike[], turn: number): TurnAnswer | null {
  let found: TurnAnswer | null = null
  for (const ev of events) {
    if (ev.type !== 'assistant/message' || num(asRec(ev.data).turn) !== turn) continue
    const text = messageText(ev, true)
    if (!text) continue
    const mid = messageIdOf(ev), sm = sourceModelOf(ev)
    found = { text, anchorSeq: num(ev.seq) ?? 0, ...(mid ? { messageId: mid } : {}), ...(sm ? { sourceModel: sm } : {}) }
  }
  return found
}

export function allTextOfTurn(events: readonly SessionEventLike[], turn: number): TurnAnswer | null {
  const parts: string[] = []
  let anchorSeq = 0, messageId: string | undefined, sourceModel: string | undefined
  for (const ev of events) {
    if (ev.type !== 'assistant/message' || num(asRec(ev.data).turn) !== turn) continue
    const text = messageText(ev, true)
    if (!text) continue
    parts.push(text)
    anchorSeq = num(ev.seq) ?? anchorSeq
    messageId = messageIdOf(ev) ?? messageId
    sourceModel = sourceModelOf(ev) ?? sourceModel
  }
  return parts.length ? { text: parts.join('\n\n'), anchorSeq, ...(messageId ? { messageId } : {}), ...(sourceModel ? { sourceModel } : {}) } : null
}

export function turnOfMessage(events: readonly SessionEventLike[], messageId: string): (TurnAnswer & { turn: number }) | null {
  for (const ev of events) {
    if (ev.type !== 'assistant/message' || messageIdOf(ev) !== messageId) continue
    const turn = num(asRec(ev.data).turn)
    if (turn === undefined) return null
    const sm = sourceModelOf(ev)
    return { text: messageText(ev, true), anchorSeq: num(ev.seq) ?? 0, turn, messageId, ...(sm ? { sourceModel: sm } : {}) }
  }
  return null
}

export function findTranslationRecord(events: readonly SessionEventLike[], turn: number, model?: string, effort?: string, messageId?: string): { seq: number; text: string; model: string; effort: string } | null {
  const scoped = Boolean(messageId)
  let exact: { seq: number; text: string; model: string; effort: string } | null = null
  let legacy: { seq: number; text: string; model: string; effort: string } | null = null
  let sawScoped = false
  for (const ev of events) {
    if (ev.type !== TRANSLATION_RECORD_TYPE) continue
    const d = asRec(ev.data)
    if ((num(d.sourceTurn) ?? num(d.turn)) !== turn) continue
    const rm = typeof d.model === 'string' ? d.model : '', re = typeof d.effort === 'string' ? d.effort : '', text = typeof d.text === 'string' ? d.text : ''
    if ((model && rm !== model) || (effort !== undefined && re !== effort) || !text.trim()) continue
    const hit = { seq: num(ev.seq) ?? 0, text, model: rm, effort: re }
    const recMsg = nonEmptyStr(d.messageId) ?? null
    if (recMsg) sawScoped = true
    if (!scoped || recMsg === messageId) exact = hit
    else if (recMsg === null) legacy = hit
  }
  return exact ?? (scoped && !sawScoped ? legacy : null)
}

export function sessionDigest(events: readonly SessionEventLike[], maxChars: number): string {
  const cap = Math.max(200, Math.round(maxChars / 4))
  const answers = new Map<number, string>()
  for (const ev of events) {
    if (ev.type !== 'assistant/message') continue
    const turn = num(asRec(ev.data).turn), text = turn !== undefined ? messageText(ev, true) : ''
    if (turn !== undefined && text) answers.set(turn, text)
  }
  const parts: string[] = [], done = new Set<number>()
  for (const ev of events) {
    if (ev.type === 'user/message') {
      const t = messageText(ev, false).trim()
      if (t) parts.push('用户：' + clip(t, 400))
    } else if (ev.type === 'assistant/message') {
      const turn = num(asRec(ev.data).turn)
      if (turn === undefined || done.has(turn)) continue
      const ans = answers.get(turn)
      if (ans?.trim()) { done.add(turn); parts.push('回复：' + clip(ans, 900)) }
    }
  }
  let kept = ''
  for (let i = parts.length - 1; i >= 0; i--) {
    const next = parts[i]! + '\n' + kept
    if (next.length > cap) break
    kept = next
  }
  return kept.trim()
}
