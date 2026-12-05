import type { EcosystemSnapshot } from '../../common/ecosystem-types.ts'

function uniqueBy<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const item of items) {
    const k = keyOf(item)
    if (!seen.has(k)) { seen.add(k); out.push(item) }
  }
  return out
}

export function mergeEcosystemSnapshots(base: EcosystemSnapshot, extras: readonly EcosystemSnapshot[]): EcosystemSnapshot {
  if (extras.length === 0) return base
  const all = [base, ...extras]
  const roots = uniqueBy(all.flatMap((s) => [...(s.workspaceRoots ?? []), ...(s.workspaceRoot ? [s.workspaceRoot] : [])]), (r) => r)
  return {
    primaryHome: base.primaryHome,
    ...(roots.length > 0 ? { workspaceRoot: base.workspaceRoot ?? roots[0] } : {}),
    workspaceRoots: roots,
    plugins: uniqueBy(all.flatMap((s) => s.plugins), (p) => `${p.source}\0${p.id}`),
    mcpServers: uniqueBy(all.flatMap((s) => s.mcpServers), (m) => `${m.source}\0${m.pluginName ?? ''}\0${m.name}`),
    skills: uniqueBy(all.flatMap((s) => s.skills), (s) => `${s.source}\0${s.pluginName ?? ''}\0${s.name}`),
    rules: uniqueBy(all.flatMap((s) => s.rules), (r) => r.path),
    agents: uniqueBy(all.flatMap((s) => s.agents), (a) => `${a.source}\0${a.name}`),
    syncedAccountCount: base.syncedAccountCount,
    lastSyncAt: base.lastSyncAt,
  }
}
