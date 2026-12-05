export function computeForkVersion(currentVersion: string, upstreamVersion: string, bumpFork?: boolean): string
export function applyForkMetadata(
  cwd: string,
  opts?: { upstreamVersion?: string; bumpFork?: boolean },
): { upstreamVersion: string; forkVersion: string }
