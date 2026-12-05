import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readJsonCached, statSafe } from '../../common/fast-io.ts'
import { defaultPoolData, isTerminalAuthError, type AccountPoolData, type ManagedAccount, type ModelFamily } from '../../common/pool-types.ts'
import { writeJsonAtomic } from './paths.ts'
import { reconcileCooldownsFromQuota } from './cooldown-reconcile.ts'

export interface PoolStoreLoadResult {
  data: AccountPoolData
  recoveredFromLastGood: boolean
  firstRun: boolean
}

const isPrimarySlotAccount = (acc: ManagedAccount): boolean => Boolean(acc.systemHome || acc.id === 'acc_primary')
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

interface PoolCacheEntry {
  file: string; mtimeMs: number; size: number; ino: number
  data: AccountPoolData; flags: Uint8Array; topFlags: number
}

const hasKeys = (o: object | undefined): boolean => { if (!o) return false; for (const _ in o) return true; return false }

function buildPoolCache(file: string, mtimeMs: number, size: number, ino: number, data: AccountPoolData): PoolCacheEntry {
  const accs = data.accounts, flags = new Uint8Array(accs.length)
  for (let i = 0; i < accs.length; i++) {
    const a = accs[i]!
    flags[i] = (hasKeys(a.cooldowns) ? 1 : 0) | (hasKeys(a.quotas) ? 2 : 0) | (a.modelCooldowns ? 4 : 0) | (a.quotaGateClearedAt ? 8 : 0) | (a.dedicatedGroups ? 16 : 0) | (a.quotaUnavailable ? 32 : 0)
  }
  const topFlags = (data.activeAccountIds ? 1 : 0) | (data.manualPinAtByFamily ? 2 : 0) | (data.resolvedActiveAccountIds ? 4 : 0)
  return { file, mtimeMs, size, ino, data, flags, topFlags }
}

function clonePoolCache(entry: PoolCacheEntry): AccountPoolData {
  const d = entry.data, src = d.accounts, flags = entry.flags, n = src.length
  const accounts = new Array<ManagedAccount>(n)
  for (let i = 0; i < n; i++) {
    const a = src[i]!, f = flags[i]!, c = { ...a }
    c.cooldowns = (f & 1) ? { ...a.cooldowns } : {}
    c.quotas = (f & 2) ? { ...a.quotas } : {}
    if (f & 60) {
      if (f & 4) c.modelCooldowns = { ...a.modelCooldowns }
      if (f & 8) c.quotaGateClearedAt = { ...a.quotaGateClearedAt }
      if (f & 16) c.dedicatedGroups = a.dedicatedGroups!.slice()
      if (f & 32) c.quotaUnavailable = { ...a.quotaUnavailable! }
    }
    accounts[i] = c
  }
  const out = { ...d }
  out.accounts = accounts
  if (entry.topFlags) {
    if (entry.topFlags & 1) out.activeAccountIds = { ...d.activeAccountIds }
    if (entry.topFlags & 2) out.manualPinAtByFamily = { ...d.manualPinAtByFamily }
    if (entry.topFlags & 4) out.resolvedActiveAccountIds = { ...d.resolvedActiveAccountIds }
  }
  return out
}

function applyPrimaryDismissalMerge(baseMerged: AccountPoolData, combinedAccounts: ManagedAccount[]): AccountPoolData {
  const droppedIds = new Set(combinedAccounts.some((a) => !isPrimarySlotAccount(a)) ? combinedAccounts.filter(isPrimarySlotAccount).map((a) => a.id) : [])
  const accounts = droppedIds.size > 0 ? combinedAccounts.filter((a) => !droppedIds.has(a.id)) : combinedAccounts
  let activeAccountIds = baseMerged.activeAccountIds
  if (activeAccountIds && droppedIds.size > 0) {
    const nextActive = { ...activeAccountIds }
    for (const [fam, accId] of Object.entries(nextActive)) if (accId && droppedIds.has(accId)) delete nextActive[fam as ModelFamily]
    activeAccountIds = nextActive
  }
  return {
    ...baseMerged, accounts, primaryDismissed: true,
    ...(baseMerged.primaryAccountId && droppedIds.has(baseMerged.primaryAccountId) ? { primaryAccountId: undefined } : {}),
    ...(baseMerged.lastActiveAccountId && droppedIds.has(baseMerged.lastActiveAccountId) ? { lastActiveAccountId: undefined } : {}),
    ...(activeAccountIds ? { activeAccountIds } : {}),
  }
}

function mergeAccountFromDisk(ourAcc: ManagedAccount, diskAcc: ManagedAccount, baseAcc: ManagedAccount | undefined, now: number): { acc: ManagedAccount; changed: boolean } {
  let changed = false
  let nextQuot = ourAcc.quotas
  const adoptedForReconcile: Partial<Record<ModelFamily, NonNullable<ManagedAccount['quotas'][ModelFamily]>>> = {}
  for (const [fam, dq] of Object.entries(diskAcc.quotas ?? {}) as [ModelFamily, ManagedAccount['quotas'][ModelFamily]][]) {
    if (!dq) continue
    if ((dq.updatedAt ?? 0) > (ourAcc.quotas?.[fam]?.updatedAt ?? 0) && (dq.updatedAt ?? 0) > (baseAcc?.quotas?.[fam]?.updatedAt ?? 0)) {
      nextQuot = { ...nextQuot, [fam]: dq }
      const dcd = diskAcc.cooldowns?.[fam]
      if (!dcd || dcd.cooldownUntil <= now) adoptedForReconcile[fam] = dq
      changed = true
    }
  }
  let nextCd = ourAcc.cooldowns
  for (const [fam, dcd] of Object.entries(diskAcc.cooldowns ?? {}) as [ModelFamily, ManagedAccount['cooldowns'][ModelFamily]][]) {
    if (!dcd || dcd.cooldownUntil <= now) continue
    if (dcd.cooldownUntil > (ourAcc.cooldowns?.[fam]?.cooldownUntil ?? 0) && dcd.cooldownUntil !== (baseAcc?.cooldowns?.[fam]?.cooldownUntil ?? 0)) {
      nextCd = { ...nextCd, [fam]: dcd }; changed = true
    }
  }
  let nextModelCd = ourAcc.modelCooldowns
  for (const [slug, dcd] of Object.entries(diskAcc.modelCooldowns ?? {})) {
    if (!dcd || dcd.cooldownUntil <= now) continue
    if (dcd.cooldownUntil > (ourAcc.modelCooldowns?.[slug]?.cooldownUntil ?? 0) && dcd.cooldownUntil !== (baseAcc?.modelCooldowns?.[slug]?.cooldownUntil ?? 0)) {
      nextModelCd = { ...(nextModelCd ?? {}), [slug]: dcd }; changed = true
    }
  }
  const adoptTos = Boolean(diskAcc.authRequired && isTerminalAuthError(diskAcc.authError)) && !Boolean(baseAcc?.authRequired && isTerminalAuthError(baseAcc.authError)) && !ourAcc.authRequired
  const adoptAcpTier = diskAcc.planTierSource === 'acp' && diskAcc.planTier !== undefined && (diskAcc.planTier !== baseAcc?.planTier || baseAcc?.planTierSource !== 'acp') && ourAcc.planTier === baseAcc?.planTier && ourAcc.planTierSource === baseAcc?.planTierSource
  const adoptEnabled = baseAcc !== undefined && typeof diskAcc.enabled === 'boolean' && diskAcc.enabled !== baseAcc.enabled && ourAcc.enabled === baseAcc.enabled
  const adoptQuotaUnavail = baseAcc !== undefined && !sameJson(diskAcc.quotaUnavailable, baseAcc.quotaUnavailable) && sameJson(ourAcc.quotaUnavailable, baseAcc.quotaUnavailable)
  const adoptDedicated = baseAcc !== undefined && !sameJson(diskAcc.dedicatedGroups, baseAcc.dedicatedGroups) && sameJson(ourAcc.dedicatedGroups, baseAcc.dedicatedGroups)
  let nextGateCleared = ourAcc.quotaGateClearedAt
  for (const [fam, dt] of Object.entries(diskAcc.quotaGateClearedAt ?? {}) as [ModelFamily, number | undefined][]) {
    if (typeof dt === 'number' && dt > (ourAcc.quotaGateClearedAt?.[fam] ?? 0) && dt > (baseAcc?.quotaGateClearedAt?.[fam] ?? 0)) {
      nextGateCleared = { ...(nextGateCleared ?? {}), [fam]: dt }; changed = true
    }
  }
  if (!changed && !adoptTos && !adoptAcpTier && !adoptEnabled && !adoptQuotaUnavail && !adoptDedicated) return { acc: ourAcc, changed: false }
  const clone: ManagedAccount = {
    ...ourAcc, quotas: { ...nextQuot }, cooldowns: { ...nextCd },
    ...(nextModelCd ? { modelCooldowns: { ...nextModelCd } } : {}),
    ...(nextGateCleared ? { quotaGateClearedAt: { ...nextGateCleared } } : {}),
  }
  if (Object.keys(adoptedForReconcile).length > 0) reconcileCooldownsFromQuota(clone, ourAcc.quotas, adoptedForReconcile, now)
  if (adoptTos) { clone.authRequired = true; clone.authError = diskAcc.authError; clone.authMarkedAt = diskAcc.authMarkedAt }
  if (adoptAcpTier) { clone.planTier = diskAcc.planTier; clone.planTierSource = diskAcc.planTierSource }
  if (adoptEnabled) clone.enabled = diskAcc.enabled
  if (adoptQuotaUnavail) { if (diskAcc.quotaUnavailable === undefined) delete clone.quotaUnavailable; else clone.quotaUnavailable = diskAcc.quotaUnavailable }
  if (adoptDedicated) { if (diskAcc.dedicatedGroups === undefined) delete clone.dedicatedGroups; else clone.dedicatedGroups = [...diskAcc.dedicatedGroups] }
  return { acc: clone, changed: true }
}

function normalizeParsedPool(parsed: AccountPoolData): AccountPoolData {
  parsed.accounts = parsed.accounts.filter((acc) => acc && typeof acc === 'object' && (acc as { type?: string }).type !== 'gemini-web')
  const liveIds = new Set(parsed.accounts.map((a) => a.id))
  if (parsed.lastActiveAccountId && !liveIds.has(parsed.lastActiveAccountId)) parsed.lastActiveAccountId = undefined
  if (parsed.primaryAccountId && !liveIds.has(parsed.primaryAccountId)) parsed.primaryAccountId = undefined
  if (parsed.activeAccountIds) {
    for (const [fam, id] of Object.entries(parsed.activeAccountIds)) if (!id || !liveIds.has(id)) delete parsed.activeAccountIds[fam as ModelFamily]
  }
  for (let i = 0; i < parsed.accounts.length; i++) {
    let acc = parsed.accounts[i]
    if (!acc || typeof acc !== 'object') continue
    if (acc.cooldowns == null || acc.quotas == null || acc.enabled === undefined) {
      acc = { ...acc, cooldowns: acc.cooldowns ?? {}, quotas: acc.quotas ?? {}, enabled: acc.enabled ?? true }
      parsed.accounts[i] = acc
    }
    if (acc.quotaGateClearedAt !== undefined && (typeof acc.quotaGateClearedAt !== 'object' || acc.quotaGateClearedAt === null)) acc.quotaGateClearedAt = undefined
    for (const [fam, cd] of Object.entries(acc.cooldowns)) {
      if (cd && cd.reason === 'agy run aborted by caller') delete acc.cooldowns[fam as ModelFamily]
    }
  }
  return { ...defaultPoolData(), ...parsed, mode: 'sequential' }
}

export class PoolStore {
  private readonly baseDir: string
  private readonly file: string
  private readonly knownIds = new Set<string>()
  private persistedJson = ''
  private loadCache: PoolCacheEntry | null = null

  constructor(baseDir: string) {
    this.baseDir = baseDir
    this.file = join(baseDir, 'pool.json')
  }

  markKnown(id: string): void { this.knownIds.add(id) }
  snapshot(data: AccountPoolData): void { this.persistedJson = JSON.stringify(data) }

  load(): PoolStoreLoadResult {
    const primary = this.readPoolFile(this.file)
    if (primary) return { data: primary, recoveredFromLastGood: false, firstRun: false }
    try { if (statSafe(this.file)) copyFileSync(this.file, this.file + '.corrupt-' + Date.now()) } catch {}
    const lastGood = this.readPoolFile(this.file + '.last-good')
    if (lastGood) return { data: lastGood, recoveredFromLastGood: true, firstRun: false }
    return { data: defaultPoolData(), recoveredFromLastGood: false, firstRun: !statSafe(this.file) && !statSafe(this.file + '.last-good') }
  }

  private readPoolFile(file: string): AccountPoolData | null {
    const st = statSafe(file)
    if (!st || !st.isFile()) {
      if (this.loadCache?.file === file) this.loadCache = null
      return null
    }
    const hit = this.loadCache
    if (hit && hit.file === file && hit.mtimeMs === st.mtimeMs && hit.size === st.size && hit.ino === st.ino) {
      return clonePoolCache(hit)
    }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as AccountPoolData
      if (parsed && Array.isArray(parsed.accounts)) {
        const entry = buildPoolCache(file, st.mtimeMs, st.size, st.ino, normalizeParsedPool(parsed))
        this.loadCache = entry
        return clonePoolCache(entry)
      }
    } catch {}
    if (this.loadCache?.file === file) this.loadCache = null
    return null
  }

  persist(data: AccountPoolData): AccountPoolData {
    const serialized = JSON.stringify(data)
    let merged: AccountPoolData = data
    try {
      if (statSafe(this.file)?.isFile()) {
        const onDisk = JSON.parse(readFileSync(this.file, 'utf8')) as AccountPoolData
        const base = this.persistedJson ? (JSON.parse(this.persistedJson) as AccountPoolData) : null
        const baseMap = new Map((base?.accounts ?? []).map((a) => [a.id, a]))
        if (onDisk && Array.isArray(onDisk.accounts)) {
          const onDiskMap = new Map(onDisk.accounts.filter((a): a is ManagedAccount => Boolean(a && typeof a === 'object' && a.id !== undefined)).map((a) => [a.id, a]))
          let accountMerged = false
          const now = Date.now()
          const nextAccounts = data.accounts.map((ourAcc) => {
            const diskAcc = onDiskMap.get(ourAcc.id)
            if (!diskAcc || !this.knownIds.has(ourAcc.id)) return ourAcc
            const res = mergeAccountFromDisk(ourAcc, diskAcc, baseMap.get(ourAcc.id), now)
            if (res.changed) accountMerged = true
            return res.acc
          })
          const adoptPrimaryDismissed = onDisk.primaryDismissed === true && base?.primaryDismissed !== true && data.primaryDismissed !== true
          const adoptPrimaryCleared = base?.primaryDismissed === true && data.primaryDismissed === true && onDisk.primaryDismissed !== true
          const dismissPrimary = (data.primaryDismissed === true && !adoptPrimaryCleared) || adoptPrimaryDismissed
          const ours = new Set(data.accounts.map((a) => a.id))
          const foreign = onDisk.accounts.filter((a) => a && typeof a === 'object' && a.id !== undefined && !ours.has(a.id) && !this.knownIds.has(a.id) && !(dismissPrimary && isPrimarySlotAccount(a)))
          const combinedIds = new Set([...nextAccounts, ...foreign].map((a) => a.id))
          let nextActiveIds = data.activeAccountIds
          if (base && onDisk.activeAccountIds) {
            for (const [fam, diskId] of Object.entries(onDisk.activeAccountIds) as [ModelFamily, string | undefined][]) {
              const baseId = base.activeAccountIds?.[fam]
              if (diskId && diskId !== baseId && data.activeAccountIds?.[fam] === baseId && combinedIds.has(diskId)) {
                nextActiveIds = { ...(nextActiveIds ?? {}), [fam]: diskId }; accountMerged = true
              }
            }
          }
          if (foreign.length > 0 || accountMerged || adoptPrimaryDismissed || adoptPrimaryCleared) {
            const combined = adoptPrimaryCleared
              ? [...foreign.filter(isPrimarySlotAccount), ...nextAccounts, ...foreign.filter((a) => !isPrimarySlotAccount(a))]
              : [...nextAccounts, ...foreign]
            merged = { ...data, accounts: combined, ...(nextActiveIds !== data.activeAccountIds ? { activeAccountIds: nextActiveIds } : {}) }
            if (adoptPrimaryCleared) { delete merged.primaryDismissed; if (!merged.primaryAccountId) merged.primaryAccountId = foreign.find(isPrimarySlotAccount)?.id }
            if (adoptPrimaryDismissed) merged = applyPrimaryDismissalMerge(merged, combined)
          }
        }
      }
    } catch {}
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      if (serialized === this.persistedJson && merged === data) return merged
      const body = JSON.stringify(merged, null, 2)
      this.loadCache = null
      writeJsonAtomic(this.file, body)
      for (const acc of merged.accounts) this.knownIds.add(acc.id)
      this.persistedJson = JSON.stringify(merged)
      try { writeJsonAtomic(this.file + '.last-good', body) } catch {}
      return merged
    } catch (e) {
      try { console.error('[dsh-agy-link] pool persist failed: ' + String(e)) } catch {}
      return data
    }
  }

  bootstrapDefaultAccount(data: AccountPoolData, getSysProxy: (() => string | undefined) | undefined, opts: { firstRun: boolean }): AccountPoolData {
    if (data.accounts.some((a) => a.systemHome) || data.primarySeeded === true) return data
    if (data.primaryDismissed === true && data.accounts.length > 0) return data
    if (!opts.firstRun) { data.primarySeeded = true; return this.persist(data) }
    const sysProxy = getSysProxy?.()
    const primary: ManagedAccount = {
      id: 'acc_primary', alias: 'Primary account (system sign-in)', defaultAlias: true, dir: '', systemHome: true,
      ...(sysProxy ? { proxyUrl: sysProxy } : {}), enabled: true, createdAt: Date.now(), cooldowns: {}, quotas: {},
    }
    data.accounts.unshift(primary)
    data.primaryAccountId = primary.id
    data.primarySeeded = true
    return this.persist(data)
  }

  normalizeLegacyPrimary(data: AccountPoolData): AccountPoolData {
    const primary = data.accounts.find((a) => a.id === 'acc_primary' || a.systemHome)
    if (!primary) return data
    let changed = false
    if (!primary.systemHome || primary.dir) {
      primary.dir = ''; primary.systemHome = true; primary.alias = 'Primary account (system sign-in)'; primary.defaultAlias = true
      data.primaryAccountId = primary.id; changed = true
    }
    if (process.platform === 'win32') {
      const parsed = readJsonCached<{ email?: string } | null>(join(this.baseDir, '.primary-credential.json'), null)
      if (parsed && typeof parsed.email === 'string' && parsed.email && primary.email !== parsed.email) {
        primary.email = parsed.email; changed = true
      }
    }
    return changed ? this.persist(data) : data
  }
}
