export const STATUS_TIMEOUT_MS = 5_000
export const WRITE_TIMEOUT_MS = 20_000
export const WARMUP_WRITE_TIMEOUT_MS = 90_000
export const MIN_WARMUP_INTERVAL_HOURS = 3
export const ROUTE_TIMEOUT_MS = 30_000
export const ROUTE_DEADLINE_SLACK_MS = 15_000
export const longRouteTimeout = (jobTimeoutMs: number): number =>
  Math.max(ROUTE_TIMEOUT_MS, (Number.isFinite(jobTimeoutMs) && jobTimeoutMs > 0 ? jobTimeoutMs : ROUTE_TIMEOUT_MS) + ROUTE_DEADLINE_SLACK_MS)
export const QUOTA_REFRESH_DEDUP_MS = 90_000
export const QUOTA_ENDPOINT_DOWN_MS = 10 * 60_000
export const QUOTA_LICENSE_RETRY_MS = 6 * 3600_000
export const CLI_USAGE_TIMEOUT_RETRY_MS = 10 * 60_000
export const QUOTA_FREE_TIER_RETRY_MS = 7 * 24 * 3600_000
export const QUOTA_SUMMARY_REFUSED_RETRY_MS = 1 * 3600_000
export const QUOTA_FORCE_CONCURRENCY = 2
export const WATCHDOG_GRACE_MS = 5_000
export const IDLE_BACKGROUND_GRACE_MS = 5_000
