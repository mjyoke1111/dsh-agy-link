import { translateOr } from '../i18n-bridge.ts'
import { NS } from '../locales.ts'
import { currentSessionId, serviceOf, servicesContext } from '../services.ts'
import { getStatusSnapshot, isUiVisible, subscribeStatusSnapshot, type StatusPayload } from '../status.ts'
import { OrchestrationPanel, OrchestrationTabTitle } from './Panel.ts'

export const ORCHESTRATION_TAB_KIND = 'agy-orchestration'
export const ORCHESTRATION_TAB_ID = 'agy-link-orchestration'

interface TabRegistryLike { register(definition: Record<string, unknown>): () => void }
interface SidebarLike {
  mounted?: { getSnapshot?: () => unknown }
  openTab?: (kind: string, options?: Record<string, unknown>) => void
  openTabIn?: (sessionId: string, kind: string, options?: Record<string, unknown>) => void
}
interface SlotHost {
  slots: { inject(name: string, register: () => () => void): (() => void) | void; register(opts: Record<string, unknown>, C: (p?: unknown) => unknown): () => void }
  effect(fn: () => (() => void) | void, label?: string): void
}

const regSlot = (host: SlotHost, name: string, extra: Record<string, unknown>, C: (p?: unknown) => unknown): (() => void) => {
  let inner: (() => void) | null = null
  const off = host.slots.inject(name, () => {
    inner = host.slots.register({ name, key: ORCHESTRATION_TAB_ID, locale: NS, ...extra }, C)
    return () => { inner?.(); inner = null }
  })
  return typeof off === 'function' ? off : () => { inner?.(); inner = null }
}

const RETRY_DELAY_MS = 200
const MAX_RETRIES = 150
let installed = false, retries = 0
let retryTimer: ReturnType<typeof setTimeout> | null = null

function scheduleRetry(ctx: unknown): void {
  if (installed || retryTimer !== null || retries >= MAX_RETRIES || typeof setTimeout !== 'function') return
  retryTimer = setTimeout(() => { retryTimer = null; retries += 1; if (!installed) installOrchestrationTab(ctx) }, RETRY_DELAY_MS)
}

export function installOrchestrationTab(ctx: unknown): boolean {
  const tabs = serviceOf<TabRegistryLike>(ctx, 'sidebarRightTabs')
  if (tabs === undefined || typeof tabs.register !== 'function') { scheduleRetry(ctx); return false }
  const host = ctx as SlotHost
  host.effect(() => {
    let disposers: Array<() => void> = []
    const teardown = () => { for (const d of disposers) d(); disposers = [] }
    const sync = (visible: boolean) => {
      if (visible && disposers.length === 0) {
        disposers = [
          tabs.register({ id: ORCHESTRATION_TAB_ID, kind: ORCHESTRATION_TAB_KIND, title: () => translateOr('orchestration.title', 'Orchestration') }),
          regSlot(host, 'sidebar.right.pane.tab', { inject: (sessionId: string) => ({ sessionId }) }, OrchestrationPanel as (p?: unknown) => unknown),
          regSlot(host, 'sidebar.right.pane.tab.title', {}, OrchestrationTabTitle),
        ]
      } else if (!visible && disposers.length > 0) teardown()
    }
    sync(isUiVisible(getStatusSnapshot(), 'showOrchestration'))
    const unsub = subscribeStatusSnapshot((st) => sync(isUiVisible(st, 'showOrchestration')))
    return () => { unsub(); teardown() }
  }, 'agy-link: orchestration tab type')
  installed = true
  return true
}

export function openOrchestrationTab(): boolean {
  if (!canOpenOrchestrationTab()) return false
  const ctx = servicesContext()
  const sidebar = serviceOf<SidebarLike>(ctx, 'sidebarRight')
  if (!sidebar) return false
  try { sidebar.openTab?.(ORCHESTRATION_TAB_KIND); return typeof sidebar.openTab === 'function' } catch {
    const session = currentSessionId(ctx)
    if (session !== '' && typeof sidebar.openTabIn === 'function') { sidebar.openTabIn(session, ORCHESTRATION_TAB_KIND); return true }
    return false
  }
}

export function canOpenOrchestrationTab(status?: StatusPayload | null): boolean {
  return isUiVisible(status ?? getStatusSnapshot(), 'showOrchestration') && serviceOf<SidebarLike>(servicesContext(), 'sidebarRight') !== undefined
}
