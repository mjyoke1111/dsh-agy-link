export const GO_KEYRING_PREFIX = 'go-keyring-base64:'
export function unwrapGoKeyringPayload(raw: string): string {
  const t = raw.trim()
  return t.startsWith(GO_KEYRING_PREFIX) ? Buffer.from(t.slice(GO_KEYRING_PREFIX.length), 'base64').toString('utf8') : t
}
export const wrapGoKeyringPayload = (rawJson: string): string => GO_KEYRING_PREFIX + Buffer.from(rawJson, 'utf8').toString('base64')
