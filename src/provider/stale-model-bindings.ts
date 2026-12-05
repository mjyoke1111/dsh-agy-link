import { modelFamilyOf, sharedArgonPeerFamily, type ManagedAccount } from '../common/pool-types.ts'
import { resolveModelSlug } from '../host/models.ts'
import type { SessionStore } from '../host/sessions.ts'

export function clearStaleFamilyModelBindings(
  store: SessionStore, bindingKey: string, currentModel: string, account: ManagedAccount | undefined,
): void {
  if (!bindingKey) return
  const targetFam = modelFamilyOf(currentModel)
  if (targetFam === 'unknown') return
  const targetSlug = resolveModelSlug(currentModel), prefix = `${bindingKey}:`
  const peerFam = account !== undefined ? sharedArgonPeerFamily(account, targetFam) : undefined
  for (const [k, b] of Object.entries(store.all())) {
    if (!k.startsWith(prefix) || !b?.model || resolveModelSlug(b.model) === targetSlug) continue
    const bFam = modelFamilyOf(b.model)
    if (bFam === targetFam || (peerFam !== undefined && bFam === peerFam)) store.delete(k)
  }
}
