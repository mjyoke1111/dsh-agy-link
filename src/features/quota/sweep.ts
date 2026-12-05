export interface SweepOptions<T> {
  egressOf: (account: T) => string
  run: (account: T) => Promise<void>
  staggerMs: () => number
  concurrency?: number
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export async function runStaggered<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>, staggerMs: () => number): Promise<void> {
  const queue = [...items]
  if (!queue.length) return
  const width = Math.max(1, Math.min(Math.floor(limit), queue.length))
  let nextSlotAt = 0, reserved = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const item = queue.shift()
      if (item === undefined) return
      const now = Date.now()
      let wait = 0
      if (reserved === 0) nextSlotAt = now
      else {
        const scheduled = Math.max(now, nextSlotAt + Math.max(0, staggerMs()))
        wait = scheduled - now
        nextSlotAt = scheduled
      }
      reserved++
      if (wait > 0) await sleep(wait)
      await run(item)
    }
  }
  await Promise.all(Array.from({ length: width }, () => worker()))
}

export async function sweepAccountsByEgress<T>(accounts: readonly T[], options: SweepOptions<T>): Promise<void> {
  const groups = new Map<string, T[]>()
  for (const acc of accounts) {
    const k = options.egressOf(acc), g = groups.get(k)
    if (g) g.push(acc); else groups.set(k, [acc])
  }
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 1))
  await Promise.allSettled([...groups.values()].map((g) => runStaggered(g, concurrency, options.run, options.staggerMs)))
}
