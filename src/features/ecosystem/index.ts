import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { writeFileAtomicSync } from '../../common/atomic-write.ts'
import { readJsonCached } from '../../common/fast-io.ts'
import type { EcosystemSnapshot, EcosystemSyncReport } from '../../common/ecosystem-types.ts'
import type { ManagedAccount } from '../../common/pool-types.ts'
import type { PluginConfig } from '../../common/types.ts'
import type { AccountPoolManager } from '../../host/pool.ts'
import { inspectEcosystem, invalidateEcosystemCache } from './inventory.ts'
import { mergeEcosystemSnapshots } from './merge.ts'
import { syncEcosystemToPool, syncEcosystemToPoolAsync } from './sync.ts'

export interface EcosystemServiceOpts {
  pool: Pick<AccountPoolManager, 'getAccounts'>
  getConfig: () => PluginConfig
  primaryHome?: string
  log?: (msg: string) => void
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export class EcosystemService {
  private readonly primaryHome: string
  private lastSyncAt: number | null = null
  private syncedAccountCount = 0

  constructor(private readonly opts: EcosystemServiceOpts) {
    this.primaryHome = opts.primaryHome || homedir()
  }

  inspect(workspaceRoot?: string, additionalRoots: readonly string[] = []): EcosystemSnapshot {
    const cfgRoot = this.opts.getConfig().workspaceRoot.trim()
    const resolvedRoot = workspaceRoot?.trim() || (cfgRoot !== '' ? cfgRoot : undefined)
    const base = this.snapshotAt(resolvedRoot)
    if (resolvedRoot !== undefined) return base
    const roots = [...new Set(additionalRoots.map((r) => r.trim()).filter(Boolean))]
    return mergeEcosystemSnapshots(base, roots.map((root) => this.snapshotAt(root)))
  }

  private snapshotAt(workspaceRoot?: string): EcosystemSnapshot {
    return inspectEcosystem({ primaryHome: this.primaryHome, ...(workspaceRoot ? { workspaceRoot } : {}), syncedAccountCount: this.syncedAccountCount, lastSyncAt: this.lastSyncAt })
  }

  syncAll(req: { force?: boolean; accountIds?: readonly string[] } = {}): EcosystemSyncReport {
    const accounts = this.resolveSyncTargets(req)
    return accounts ? this.recordSyncReport(syncEcosystemToPool({ primaryHome: this.primaryHome, accounts, log: this.opts.log }), req) : this.skippedSyncReport()
  }

  async syncAllAsync(req: { force?: boolean; accountIds?: readonly string[] } = {}): Promise<EcosystemSyncReport> {
    const accounts = this.resolveSyncTargets(req)
    return accounts ? this.recordSyncReport(await syncEcosystemToPoolAsync({ primaryHome: this.primaryHome, accounts, log: this.opts.log }), req) : this.skippedSyncReport()
  }

  private resolveSyncTargets(req: { force?: boolean; accountIds?: readonly string[] }): readonly ManagedAccount[] | null {
    if (!req.force && !this.opts.getConfig().syncAccountCustomizations) return null
    const all = this.opts.pool.getAccounts()
    return req.accountIds?.length ? all.filter((a) => req.accountIds!.includes(a.id)) : all
  }

  private skippedSyncReport(): EcosystemSyncReport {
    return { primaryHome: this.primaryHome, syncedAccounts: [], skippedAccounts: this.opts.pool.getAccounts().map((a) => a.id), copiedFiles: 0, removedFiles: 0, errors: [], syncedAt: Date.now() }
  }

  private recordSyncReport(report: EcosystemSyncReport, req: { accountIds?: readonly string[] }): EcosystemSyncReport {
    this.lastSyncAt = report.syncedAt
    if (!req.accountIds?.length) this.syncedAccountCount = report.syncedAccounts.length
    if (report.copiedFiles > 0 || report.removedFiles > 0 || report.errors.length > 0) {
      this.opts.log?.(`ecosystem sync: ${report.syncedAccounts.length} account(s), +${report.copiedFiles}/-${report.removedFiles} file(s)${report.errors.length ? `, ${report.errors.length} error(s)` : ''}`)
    }
    return report
  }

  syncAccount(account: ManagedAccount): EcosystemSyncReport {
    const report = syncEcosystemToPool({ primaryHome: this.primaryHome, accounts: [account], log: this.opts.log })
    if (report.syncedAccounts.length > 0) this.lastSyncAt = report.syncedAt
    return report
  }

  setPluginEnabled(pluginId: string, enabled: boolean, workspaceRoot?: string): EcosystemSnapshot {
    const cleanId = pluginId.trim()
    if (!/^[A-Za-z0-9._-]+$/.test(cleanId) || cleanId === '.' || cleanId === '..') throw new Error(`Invalid plugin id: ${pluginId}`)
    const configDir = join(this.primaryHome, '.gemini', 'config'), configFile = join(configDir, 'config.json')
    mkdirSync(configDir, { recursive: true })
    const raw = readJsonCached<unknown>(configFile, null)
    const doc: Record<string, unknown> = isObj(raw) ? { ...raw } : {}
    const pluginsMap: Record<string, unknown> = isObj(doc.plugins) ? { ...doc.plugins } : {}
    const prev = isObj(pluginsMap[cleanId]) ? pluginsMap[cleanId] : {}
    pluginsMap[cleanId] = { ...prev, enabled }
    doc.plugins = pluginsMap
    writeFileAtomicSync(configFile, JSON.stringify(doc, null, 2))
    invalidateEcosystemCache(this.primaryHome)
    if (this.opts.getConfig().syncAccountCustomizations) this.syncAll({ force: true })
    return this.inspect(workspaceRoot)
  }
}
