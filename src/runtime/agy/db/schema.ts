export interface CachedStep { name: string; args: Record<string, unknown> }

export interface AgyDbCache {
  conversationId: string
  steps: Map<number, CachedStep>
  thoughts: Map<number, string>
  results: Map<number, string>
  checkedSteps: Set<number>
  maxSeenIdx: number
  cacheTime: number
  loaded: boolean
}

export interface AgyDbData {
  steps: Map<number, CachedStep>; thoughts: Map<number, string>; results: Map<number, string>
  seenSteps: Set<number>; maxSeenIdx: number
}

export const TOOL_STEP_TYPES = new Set([5, 7, 8, 9, 17, 21, 33, 101, 132, 138, 139])
export const MAX_CACHE_AGE_MS = 300_000
export const STEP_FILTER_SQL = '(step_type IN (5,7,8,9,14,15,17,21,33,101,132,138,139)) AND length(step_payload) > 20'
export const STEP_QUERY_SQL = `SELECT idx, step_type, hex(step_payload) AS payload_hex FROM steps WHERE ${STEP_FILTER_SQL}`
export const STEP_QUERY_RAW_SQL = `SELECT idx, step_type, step_payload FROM steps WHERE ${STEP_FILTER_SQL} AND idx >= ?`
