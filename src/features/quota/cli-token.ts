export const CLI_TOKEN_SAFETY_MS = 120_000

export function tokenRemainingMs(tok: { expiryMs?: number } | null | undefined, now = Date.now()): number {
  return typeof tok?.expiryMs === 'number' ? tok.expiryMs - now : Number.NEGATIVE_INFINITY
}

export function isTokenSafeForCli(tok: { accessToken?: string; expiryMs?: number } | null | undefined, now = Date.now()): boolean {
  return Boolean(tok?.accessToken) && tokenRemainingMs(tok, now) >= CLI_TOKEN_SAFETY_MS
}

export interface CliTokenPrepDeps {
  readStored(): Promise<{ accessToken?: string; expiryMs?: number } | null>
  refresh(): Promise<boolean>
  syncSlot?(): boolean
  log?(msg: string): void
  now?(): number
}

export async function prepareCliToken(deps: CliTokenPrepDeps): Promise<boolean> {
  const now = deps.now?.() ?? Date.now()
  const before = await deps.readStored()
  if (isTokenSafeForCli(before, now)) return true
  const rem = tokenRemainingMs(before, now)
  deps.log?.(`[agy-link] CLI quota read: the stored token ${Number.isFinite(rem) ? `has ${Math.round(rem / 1000)}s left` : 'has no known expiry'} — refreshing before the spawn instead of letting agy open a browser`)
  if (!(await deps.refresh())) {
    deps.log?.('[agy-link] CLI quota read skipped: the token could not be refreshed (REST will answer)')
    return false
  }
  if (deps.syncSlot !== undefined && !deps.syncSlot()) {
    deps.log?.('[agy-link] CLI quota read skipped: the refreshed token could not be written to the credential slot')
    return false
  }
  if (!isTokenSafeForCli(await deps.readStored(), deps.now?.() ?? Date.now())) {
    deps.log?.('[agy-link] CLI quota read skipped: the credential agy would load is still outside the safety window')
    return false
  }
  return true
}
