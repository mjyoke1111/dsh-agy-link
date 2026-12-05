export interface CredentialPlatform {
  platform: NodeJS.Platform
  readSlot(): string | null
  readSlotFresh?(): string | null
  writeSlot(raw: string): boolean
  identify(raw: string | null | undefined, proxyUrl?: string): Promise<string | undefined>
}
export type SlotIo = CredentialPlatform
