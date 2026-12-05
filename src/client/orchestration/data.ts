import { base, STATUS_TIMEOUT_MS, timedSignal, win } from '../api.ts'
import { useEffect, useState } from '../react.ts'
import { isScrollActive, onScrollIdle } from '../scroll-guard.ts'
import type { OrchestrationResponse, OrchestrationSnapshot } from './types.ts'

const LIVE_POLL_MS = 1200
const IDLE_POLL_MS = 5000
export const UNAVAILABLE_AFTER_FAILURES = 3

export interface OrchestrationState { snapshot: OrchestrationSnapshot | null; loaded: boolean; unavailable: boolean }

const EMPTY_STATE: OrchestrationState = { snapshot: null, loaded: false, unavailable: false }
let state: OrchestrationState = { ...EMPTY_STATE }
const listeners = new Set<() => void>()
let currentSession = ''
let timer: ReturnType<typeof setTimeout> | null = null
let inFlight = false
let failures = 0
let disabledByHost = false
let lastEtag: string | null = null
let lastSnapshotJson: string | null = null
let pendingEmit = false
let cancelScrollIdle: (() => void) | null = null

const emit = (): void => { for (const fn of [...listeners]) fn() }
const clearTimer = (): void => { if (timer !== null) { clearTimeout(timer); timer = null } }
const clearDeferredEmit = (): void => { pendingEmit = false; cancelScrollIdle?.(); cancelScrollIdle = null }
const resetSessionCache = (session = ''): void => {
  currentSession = session; failures = 0; disabledByHost = false; lastEtag = null; lastSnapshotJson = null
  clearDeferredEmit(); state = { ...EMPTY_STATE }
}

function scheduleEmit(): void {
  if (isScrollActive()) {
    pendingEmit = true
    if (cancelScrollIdle === null) {
      cancelScrollIdle = onScrollIdle(() => {
        const u = cancelScrollIdle; cancelScrollIdle = null; u?.()
        if (pendingEmit) { pendingEmit = false; emit() }
      })
    }
    return
  }
  clearDeferredEmit(); emit()
}

function schedule(ms: number): void {
  clearTimer()
  const handle = setTimeout(() => { timer = null; void poll() }, ms)
  ;(handle as unknown as { unref?: () => void }).unref?.()
  timer = handle
}

function noteFailure(): void {
  failures += 1
  if (state.snapshot === null && failures >= UNAVAILABLE_AFTER_FAILURES && !state.unavailable) {
    state = { ...state, unavailable: true }; scheduleEmit()
  }
}

async function poll(): Promise<void> {
  if (inFlight || currentSession === '') return
  if ((win.document as { hidden?: boolean } | undefined)?.hidden === true) {
    if (listeners.size > 0) schedule(state.snapshot?.live ? LIVE_POLL_MS : IDLE_POLL_MS)
    return
  }
  const session = currentSession
  inFlight = true
  try {
    const init: Record<string, unknown> = {}
    const signal = timedSignal(STATUS_TIMEOUT_MS)
    if (signal !== undefined) init.signal = signal
    if (lastEtag !== null) init.headers = { 'If-None-Match': lastEtag }
    const res = await win.fetch?.(`${base}/plugins/agy-link/orchestration?session=${encodeURIComponent(session)}`, init) as {
      ok?: boolean; status?: number; headers?: { get?: (n: string) => string | null }; json?: () => Promise<unknown>
    } | undefined
    if (currentSession !== session) return
    if (!res) { noteFailure(); return }
    if (res.status === 304) { failures = 0; return }
    if (!res.ok) { noteFailure(); return }
    const payload = (await res.json?.()) as OrchestrationResponse | null | undefined
    if (currentSession !== session) return
    if (payload?.disabled === true) {
      disabledByHost = true; failures = 0; clearTimer()
      state = { snapshot: null, loaded: true, unavailable: false }; scheduleEmit(); return
    }
    if (payload && payload.orchestration !== undefined) {
      failures = 0
      const etag = res.headers?.get?.('etag') ?? res.headers?.get?.('ETag') ?? null
      lastEtag = typeof etag === 'string' && etag !== '' ? etag : null
      let nextJson: string | null = null
      try { nextJson = JSON.stringify(payload.orchestration) } catch {}
      if (state.loaded && !state.unavailable && nextJson !== null && nextJson === lastSnapshotJson) return
      lastSnapshotJson = nextJson
      state = { snapshot: payload.orchestration, loaded: true, unavailable: false }; scheduleEmit(); return
    }
    noteFailure()
  } catch { noteFailure() } finally {
    inFlight = false
    if (!disabledByHost && currentSession !== '' && listeners.size > 0) {
      schedule(state.snapshot?.live ? LIVE_POLL_MS : IDLE_POLL_MS)
    }
  }
}

export function useOrchestration(sessionId: string, enabled = true): OrchestrationState & { refresh: () => void } {
  const [, setTick] = useState(0)
  useEffect(() => {
    if (enabled === false) return undefined
    const listener = (): void => setTick((n) => n + 1)
    listeners.add(listener)
    if (sessionId !== '' && sessionId !== currentSession) { resetSessionCache(sessionId); emit() }
    if (sessionId !== '' && sessionId === currentSession && !inFlight) void poll()
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) { clearTimer(); resetSessionCache('') }
    }
  }, [sessionId, enabled])
  return {
    ...state,
    refresh: () => {
      failures = 0; lastEtag = null; disabledByHost = false
      if (state.unavailable) { state = { ...state, unavailable: false }; emit() }
      void poll()
    },
  }
}

export function resetOrchestrationDataForTests(): void {
  clearTimer(); resetSessionCache(''); listeners.clear(); inFlight = false
}
