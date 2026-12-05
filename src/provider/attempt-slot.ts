import { acquireCredentialSlot, armSlotHandoff, type SlotHandoff } from '../host/credential-slot.ts'

export interface AttemptSlot { releaseOnce: () => void; armHandoff: () => SlotHandoff | null }

export function createAttemptSlot(
  concurrencyRelease: (() => void) | null,
  credentialLease: Awaited<ReturnType<typeof acquireCredentialSlot>>,
  log: ((msg: string) => void) | undefined,
): AttemptSlot {
  let release = concurrencyRelease, released = false, handoff: SlotHandoff | null = null
  const safeLeaseRelease = (): void => { try { credentialLease?.release() } catch {} }
  return {
    releaseOnce: () => {
      if (released) return
      released = true
      if (handoff !== null) handoff.dispose()
      else safeLeaseRelease()
      release?.(); release = null
    },
    armHandoff: () => {
      if (credentialLease === undefined) return null
      handoff?.cancel?.()
      handoff = armSlotHandoff({ release: safeLeaseRelease, log })
      return handoff
    },
  }
}
