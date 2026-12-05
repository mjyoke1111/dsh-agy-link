import type { ManagedAccount } from './pool-types.ts'

export const normalizeAccountEmail = (email: string | undefined): string => (email ?? '').trim().toLowerCase()
export interface DuplicateEmailGroup { email: string; ids: string[]; aliases: string[] }

export function findDuplicateEmailGroups(accounts: readonly ManagedAccount[]): DuplicateEmailGroup[] {
  const byEmail = new Map<string, { ids: string[]; aliases: string[] }>()
  for (const acc of accounts) {
    const email = normalizeAccountEmail(acc.email)
    if (!email) continue
    const alias = acc.alias || acc.id
    const bucket = byEmail.get(email)
    if (!bucket) byEmail.set(email, { ids: [acc.id], aliases: [alias] })
    else { bucket.ids.push(acc.id); bucket.aliases.push(alias) }
  }
  const out: DuplicateEmailGroup[] = []
  for (const [email, bucket] of byEmail) if (bucket.ids.length > 1) out.push({ email, ids: bucket.ids, aliases: bucket.aliases })
  return out
}

export function duplicateAccountIds(accounts: readonly ManagedAccount[]): Set<string> {
  const ids = new Set<string>()
  for (const group of findDuplicateEmailGroups(accounts)) for (const id of group.ids) ids.add(id)
  return ids
}

export function siblingAliases(acc: ManagedAccount, accounts: readonly ManagedAccount[]): string[] {
  const email = normalizeAccountEmail(acc.email)
  if (!email) return []
  const self = acc.alias || acc.id
  return accounts
    .filter((o) => o.id !== acc.id && normalizeAccountEmail(o.email) === email)
    .map((o) => { const label = o.alias || o.id; return label === self ? `${label} (${o.id})` : label })
}
