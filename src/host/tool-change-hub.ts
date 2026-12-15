import type { IncomingMessage, ServerResponse } from 'node:http'

export const TOOL_WAITERS_MAX = 64
export const TOOL_WAIT_DEFAULT_MS = 20_000
export const TOOL_WAIT_MAX_MS = 25_000

export class ToolChangeHub {
  private epoch = 0
  private readonly waiters = new Set<() => void>()
  current(): number { return this.epoch }
  noteChanged(): void { this.epoch += 1; this.releaseAll() }
  releaseAll(): void { const list = [...this.waiters]; this.waiters.clear(); for (const w of list) w() }

  async waitForChange(wanted: number, timeoutMs: number, signal: AbortSignal): Promise<number> {
    if (wanted !== this.epoch || this.waiters.size >= TOOL_WAITERS_MAX || signal.aborted) return this.epoch
    await new Promise<void>((resolve) => {
      let settled = false
      const done = (): void => { if (settled) return; settled = true; clearTimeout(timer); this.waiters.delete(done); signal.removeEventListener('abort', done); resolve() }
      const timer = setTimeout(done, Math.min(TOOL_WAIT_MAX_MS, Math.max(0, timeoutMs)))
      timer.unref?.()
      this.waiters.add(done)
      signal.addEventListener('abort', done, { once: true })
    })
    return this.epoch
  }
}

export async function handleToolChangeRoute(hub: ToolChangeHub, req: IncomingMessage, res: ServerResponse, parsedUrl: URL, sendJson: (res: ServerResponse, status: number, body: unknown) => void): Promise<boolean> {
  if (req.method !== 'GET' && req.method !== 'POST') return false
  if (parsedUrl.pathname === '/tools/version') { sendJson(res, 200, { epoch: hub.current() }); return true }
  if (parsedUrl.pathname === '/tools/wait') {
    const wRaw = Number(parsedUrl.searchParams.get('epoch') ?? '-1'), tRaw = Number(parsedUrl.searchParams.get('timeoutMs') ?? String(TOOL_WAIT_DEFAULT_MS))
    const abort = new AbortController(), onClose = (): void => abort.abort()
    res.once('close', onClose)
    const epoch = await hub.waitForChange(Number.isFinite(wRaw) ? Math.floor(wRaw) : -1, Number.isFinite(tRaw) ? Math.floor(tRaw) : TOOL_WAIT_DEFAULT_MS, abort.signal)
    res.off('close', onClose)
    if (!res.writableEnded && !res.destroyed) sendJson(res, 200, { epoch })
    return true
  }
  return false
}

export function createProcessRouteAliases(noteChanged: () => void): {
  bind: (processRoute: string, stepRoute: string) => () => void
  resolve: (rawRoute: string) => string
  clear: () => void
} {
  const aliases = new Map<string, string>()
  return {
    bind(processRoute: string, stepRoute: string): () => void {
      if (!processRoute || !stepRoute) return () => {}
      aliases.set(processRoute, stepRoute)
      noteChanged()
      let released = false
      return () => {
        if (released) return
        released = true
        if (aliases.get(processRoute) === stepRoute) aliases.delete(processRoute)
      }
    },
    resolve: (rawRoute: string): string => aliases.get(rawRoute) ?? rawRoute,
    clear: (): void => { aliases.clear() },
  }
}
