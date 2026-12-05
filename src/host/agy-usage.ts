// Quota parser & runner for `agy -p /usage` (stream-json command_result + text table fallback).
import { tmpdir } from 'node:os'
import type { FamilyQuotaInfo, ModelFamily } from '../common/pool-types.ts'
import { thirdPartyFamiliesForGroup } from '../domain/quota/buckets.ts'
import { startAgyProcess } from './runner.ts'

export interface AgyUsageBucket { id: string; name?: string; window: string; remainingFraction?: number; resetTime?: string }
export interface AgyUsageGroup { name: string; description?: string; buckets: AgyUsageBucket[] }
type QuotaFamily = Exclude<ModelFamily, 'unknown'>

const NEWLINE_RE = /\r?\n/, WEEK_RE = /week/i, SPACE_RE = /\s+/g
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : undefined)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined)

function groupsFromCommandResult(parsed: Record<string, unknown>): AgyUsageGroup[] | null {
  const command = parsed.command as Record<string, unknown> | undefined
  const rawGroups = command?.name === 'usage' ? (command.data as Record<string, unknown> | undefined)?.groups : undefined
  if (!Array.isArray(rawGroups) || rawGroups.length === 0) return null
  const groups: AgyUsageGroup[] = []
  for (const g of rawGroups) {
    if (!g || typeof g !== 'object') continue
    const group = g as Record<string, unknown>, name = str(group.name)
    if (!name) continue
    const buckets: AgyUsageBucket[] = []
    if (Array.isArray(group.buckets)) {
      for (const b of group.buckets) {
        if (!b || typeof b !== 'object') continue
        const r = b as Record<string, unknown>, id = str(r.id)
        if (id) buckets.push({ id, name: str(r.name), window: (str(r.window) ?? '').toLowerCase(), remainingFraction: num(r.remaining_fraction ?? r.remainingFraction), resetTime: str(r.reset_time ?? r.resetTime) })
      }
    }
    groups.push({ name, description: str(group.description), buckets })
  }
  return groups.length > 0 ? groups : null
}

export function parseAgyUsageOutput(stdout: string): AgyUsageGroup[] | null {
  for (const line of stdout.split(NEWLINE_RE)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{') || !trimmed.includes('command_result')) continue
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown> | null
      if (parsed?.event === 'command_result') { const groups = groupsFromCommandResult(parsed); if (groups) return groups }
    } catch { /* ignore */ }
  }
  return parseUsageTextTable(stdout)
}

export function parseUsageTextTable(text: string): AgyUsageGroup[] | null {
  const byName = new Map<string, AgyUsageGroup>()
  for (const raw of text.split(NEWLINE_RE)) {
    const cells = raw.trim().split('\t')
    if (cells.length < 3) continue
    const [groupName, label, pctCell] = cells as [string, string, string], pct = Number.parseFloat(pctCell.replace('%', '').trim())
    if (!Number.isFinite(pct)) continue
    const window = WEEK_RE.test(label) ? 'weekly' : '5h'
    let group = byName.get(groupName)
    if (!group) { group = { name: groupName, buckets: [] }; byName.set(groupName, group) }
    group.buckets.push({ id: `${groupName.toLowerCase().replace(SPACE_RE, '-')}-${window}`, name: label, window, remainingFraction: Math.min(1, Math.max(0, pct / 100)), resetTime: cells[3]?.trim() || undefined })
  }
  return byName.size > 0 ? [...byName.values()] : null
}

export function usageGroupsToFamilies(groups: readonly AgyUsageGroup[] | null, now = Date.now()): Partial<Record<ModelFamily, FamilyQuotaInfo>> {
  const out: Partial<Record<ModelFamily, FamilyQuotaInfo>> = {}
  if (!groups) return out
  for (const group of groups) {
    const name = group.name.toLowerCase(), desc = (group.description ?? '').toLowerCase()
    const isArgon = name.includes('argon') || group.buckets.some((b) => b.id.toLowerCase().includes('argon'))
    const isGoogle = !isArgon && (name.includes('gemini') || desc.includes('gemini'))
    const families: QuotaFamily[] = isArgon ? ['argon'] : isGoogle ? ['google'] : thirdPartyFamiliesForGroup(group.name, group.description)
    if (!families.length) continue
    let fiveHourFrac: number | undefined, fiveHourReset: string | undefined, weeklyFrac: number | undefined, weeklyReset: string | undefined
    for (const b of group.buckets) {
      const w = (b.window || b.id).toLowerCase()
      if (w.includes('week')) { weeklyFrac = b.remainingFraction; weeklyReset = b.resetTime }
      else if (w.includes('5h') || w.includes('five')) {
        const resetMs = b.resetTime ? Date.parse(b.resetTime) : Number.NaN
        if (!(Number.isFinite(resetMs) && resetMs <= 86_400_000)) { fiveHourFrac = b.remainingFraction; fiveHourReset = b.resetTime }
      }
    }
    for (const family of families) out[family] = { remainingFraction: fiveHourFrac, resetTime: fiveHourReset, weeklyFraction: weeklyFrac, weeklyResetTime: weeklyReset, description: group.description, updatedAt: now }
  }
  return out
}

export function mergeUsageFamilies(base: Partial<Record<ModelFamily, FamilyQuotaInfo>>, cli: Partial<Record<ModelFamily, FamilyQuotaInfo>> | null): Partial<Record<ModelFamily, FamilyQuotaInfo>> {
  if (!cli) return base
  const keys = Object.keys(cli) as ModelFamily[]
  if (!keys.length) return base
  const merged: Partial<Record<ModelFamily, FamilyQuotaInfo>> = { ...base }
  for (const family of keys) {
    const incoming = cli[family]
    if (!incoming) continue
    const existing = merged[family]
    merged[family] = {
      ...existing, ...incoming,
      ...(existing?.models !== undefined ? { models: existing.models } : {}),
      ...(incoming.description === undefined && existing?.description !== undefined ? { description: existing.description } : {}),
    }
  }
  return merged
}

export async function readAgyUsage(opts: { bin: string; env: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal; preemptAutoUpdate?: boolean }): Promise<AgyUsageGroup[] | null> {
  try {
    const proc = startAgyProcess({ bin: opts.bin, args: ['-p', '/usage', '--output-format', 'stream-json'], cwd: tmpdir(), timeoutMs: opts.timeoutMs ?? 20_000, signal: opts.signal, env: opts.env, preemptAutoUpdate: opts.preemptAutoUpdate })
    return parseAgyUsageOutput((await proc.outcome).stdout)
  } catch { return null }
}
