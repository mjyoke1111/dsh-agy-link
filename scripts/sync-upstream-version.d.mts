export function computeForkVersion(currentVersion: string, upstreamVersion: string, bumpFork?: boolean): string
export function ensureForkFiles(files: readonly string[] | undefined): string[]
export function applyForkMetadata(
  cwd: string,
  opts?: { upstreamVersion?: string; currentVersion?: string; bumpFork?: boolean; forkPackagePath?: string },
): { upstreamVersion: string; forkVersion: string }
