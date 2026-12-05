import { QUOTA_ENDPOINT_DOWN_MS } from '../../common/timeouts.ts'

export type QuotaEndpointOp = 'summary' | 'models' | 'userQuota'

export interface EndpointHealthLike {
  isDown(key: string): boolean
  noteFailure(key: string): void
  noteSuccess(key: string): void
}

export const endpointHealthKey = (op: QuotaEndpointOp, endpoint: string): string => `${op}|${endpoint}`

export class EndpointHealth implements EndpointHealthLike {
  private readonly downUntil = new Map<string, number>()
  constructor(private readonly downMs: number = QUOTA_ENDPOINT_DOWN_MS, private readonly now: () => number = () => Date.now()) {}
  isDown(key: string): boolean {
    const until = this.downUntil.get(key)
    if (until === undefined) return false
    if (until <= this.now()) { this.downUntil.delete(key); return false }
    return true
  }
  noteFailure(key: string): void { this.downUntil.set(key, this.now() + this.downMs) }
  noteSuccess(key: string): void { this.downUntil.delete(key) }
}

export function orderEndpointsByHealth<T extends string>(endpoints: readonly T[], op: QuotaEndpointOp, health?: EndpointHealthLike): T[] {
  if (!health || endpoints.length < 2) return [...endpoints]
  const healthy: T[] = [], unhealthy: T[] = []
  for (const ep of endpoints) (health.isDown(endpointHealthKey(op, ep)) ? unhealthy : healthy).push(ep)
  return !unhealthy.length || !healthy.length ? [...endpoints] : [...healthy, ...unhealthy]
}
