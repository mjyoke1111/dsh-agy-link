import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { statSafe } from '../../../common/fast-io.ts'
import { extractStepThoughts, extractToolInfo, extractToolResultText } from './extract.ts'
import { findConversationDb, isSafeConversationId } from './paths.ts'
import { MAX_CACHE_AGE_MS, STEP_QUERY_RAW_SQL, STEP_QUERY_SQL, TOOL_STEP_TYPES, type AgyDbData, type CachedStep } from './schema.ts'

const execFileAsync = promisify(execFile)
interface RawStepRow { idx: number; stepType: number; payload: Buffer }
type SqliteDbLike = { exec(sql: string): unknown; prepare(sql: string): { all(...params: unknown[]): unknown[] }; close(): void }

let nodeSqliteQuery: ((dbPath: string, sql: string) => Promise<string[]>) | null | undefined
let nodeSqliteRawQuery: ((dbPath: string, minIdx: number) => Promise<RawStepRow[]>) | null | undefined
let lastFailureAt = 0
let failureWindowMs = 0
let warnedUnavailable = false

export function __setNodeSqliteQueryForTest(fn: ((dbPath: string, sql: string) => Promise<string[]>) | null | undefined): void {
  nodeSqliteQuery = fn
  nodeSqliteRawQuery = fn !== undefined ? null : undefined
}
export const isBackingOff = (now: number): boolean => lastFailureAt !== 0 && now - lastFailureAt < failureWindowMs
export function resetReaderState(): void { lastFailureAt = 0; failureWindowMs = 0; warnedUnavailable = false }

function parseHexLines(lines: readonly string[]): RawStepRow[] {
  const out: RawStepRow[] = []
  for (const line of lines) {
    const p1 = line.indexOf('|')
    const p2 = p1 >= 0 ? line.indexOf('|', p1 + 1) : -1
    if (p2 < 0) continue
    const idx = parseInt(line.slice(0, p1), 10)
    const stepType = parseInt(line.slice(p1 + 1, p2), 10)
    const hex = line.slice(p2 + 1).trim()
    if (!Number.isFinite(idx) || !Number.isFinite(stepType) || hex === '' || hex === 'NULL') continue
    out.push({ idx, stepType, payload: Buffer.from(hex, 'hex') })
  }
  return out
}

async function queryRawViaNodeSqlite(dbPath: string, minIdx: number): Promise<RawStepRow[]> {
  if (nodeSqliteQuery === null) throw new Error('node:sqlite unavailable')
  if (nodeSqliteRawQuery === undefined && nodeSqliteQuery === undefined) {
    try {
      const mod = (await import('node:sqlite')) as { DatabaseSync?: new (path: string, options?: { readOnly?: boolean }) => SqliteDbLike }
      if (typeof mod.DatabaseSync !== 'function') throw new Error('DatabaseSync missing')
      const Database = mod.DatabaseSync
      nodeSqliteRawQuery = async (p, startIdx) => {
        let db: SqliteDbLike
        try { db = new Database(p, { readOnly: true }) } catch { db = new Database(p) }
        try {
          try { db.exec('PRAGMA busy_timeout = 2000;') } catch {}
          try { db.exec('PRAGMA query_only = ON;') } catch {}
          const rows = db.prepare(STEP_QUERY_RAW_SQL).all(startIdx) as Array<{ idx?: unknown; step_type?: unknown; step_payload?: unknown }>
          const out: RawStepRow[] = []
          for (const r of rows) {
            const idx = typeof r.idx === 'number' ? r.idx : Number(r.idx)
            const stepType = typeof r.step_type === 'number' ? r.step_type : Number(r.step_type)
            if (!Number.isFinite(idx) || !Number.isFinite(stepType)) continue
            const payload = r.step_payload instanceof Uint8Array
              ? Buffer.from(r.step_payload.buffer, r.step_payload.byteOffset, r.step_payload.byteLength)
              : typeof r.step_payload === 'string' && r.step_payload !== '' ? Buffer.from(r.step_payload, 'utf8') : null
            if (payload) out.push({ idx, stepType, payload })
          }
          return out
        } finally { db.close() }
      }
    } catch (err) {
      nodeSqliteRawQuery = null
      throw err instanceof Error ? err : new Error(String(err))
    }
  }
  if (nodeSqliteRawQuery) return nodeSqliteRawQuery(dbPath, minIdx)
  if (typeof nodeSqliteQuery === 'function') {
    const sql = minIdx > 0 ? `${STEP_QUERY_SQL} AND idx >= ${Math.floor(minIdx)}` : STEP_QUERY_SQL
    return parseHexLines(await nodeSqliteQuery(dbPath, sql))
  }
  throw new Error('node:sqlite unavailable')
}

async function queryRows(dbPath: string, minIdx: number): Promise<RawStepRow[]> {
  try { return await queryRawViaNodeSqlite(dbPath, minIdx) } catch {}
  try {
    const sql = minIdx > 0 ? `${STEP_QUERY_SQL} AND idx >= ${minIdx}` : STEP_QUERY_SQL
    const { stdout } = await execFileAsync(
      'sqlite3', ['-cmd', '.timeout 2000', '-cmd', 'PRAGMA query_only = ON;', dbPath, sql],
      { timeout: 5_000, encoding: 'utf-8', maxBuffer: 25 * 1024 * 1024 },
    )
    return parseHexLines(stdout.split('\n'))
  } catch (cliErr) {
    const unavailable = new Error('no sqlite reader available (node:sqlite and sqlite3 CLI both failed)') as Error & { code?: string }
    const cliCode = (cliErr as { code?: string } | null)?.code
    if (cliCode) unavailable.code = cliCode
    throw unavailable
  }
}

export async function loadAgyDbData(conversationId: string, accountHome?: string, sinceIdx = 0): Promise<AgyDbData> {
  const steps = new Map<number, CachedStep>(), thoughts = new Map<number, string>(), results = new Map<number, string>(), seenSteps = new Set<number>()
  let maxSeenIdx = sinceIdx > 0 ? Math.floor(sinceIdx) - 1 : -1
  const dbPath = isSafeConversationId(conversationId) ? findConversationDb(conversationId, accountHome) : null
  const st = dbPath ? statSafe(dbPath) : null
  if (!dbPath || !st || st.size === 0) return { steps, thoughts, results, seenSteps, maxSeenIdx }

  try {
    const minIdx = Number.isFinite(sinceIdx) && sinceIdx > 0 ? Math.floor(sinceIdx) : 0
    for (const { idx, stepType, payload } of await queryRows(dbPath, minIdx)) {
      seenSteps.add(idx)
      if (idx > maxSeenIdx) maxSeenIdx = idx
      const isTool = TOOL_STEP_TYPES.has(stepType)
      if (isTool) {
        const info = extractToolInfo(payload)
        if (info !== null) steps.set(idx, info)
        const resultText = extractToolResultText(payload)
        if (resultText !== null) results.set(idx, resultText)
      }
      if (stepType === 14 || stepType === 15 || isTool) {
        const th = extractStepThoughts(payload)
        if (th !== null && th.trim() !== '' && !/^SYSTEM ROLE/i.test(th.trim())) thoughts.set(idx, th)
      }
    }
    lastFailureAt = 0; failureWindowMs = 0
  } catch (err) {
    const code = (err as { code?: string }).code
    failureWindowMs = code === 'ENOENT' ? MAX_CACHE_AGE_MS : 300
    lastFailureAt = Date.now()
    if (!warnedUnavailable) {
      warnedUnavailable = true
      try {
        console.error('[dsh-agy-link] agy conversation DB unavailable (' + String(err) + ') — falling back to stream-carried metadata only' + (code === 'ENOENT' ? '; install the sqlite3 CLI for full tool args and thoughts' : ''))
      } catch {}
    }
  }
  return { steps, thoughts, results, seenSteps, maxSeenIdx }
}
