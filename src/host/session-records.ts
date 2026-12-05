export const ACP_REPORT_RECORD_TYPE = 'plugin:agy-link/acp-report'
export const ACP_NOTICE_RECORD_TYPE = 'plugin:agy-link/acp-notice'

export interface SessionRecordsDeps {
  session(id: string): { append?: (type: string, data: unknown) => { seq?: number } | number } | undefined
  log(msg: string): void
}
type AppendPluginRecord = (session: unknown, type: string, data: unknown) => number
export interface SessionRecords {
  appendRecordTo(sessionId: string, type: string, data: unknown, what: string): Promise<number | null>
  appendPluginRecordTo(sessionId: string, type: string, data: unknown): Promise<number | null>
  appendAcpNotice(sessionKey: string, notice: { kind: string; text: string }): void
}

export function createSessionRecords(deps: SessionRecordsDeps): SessionRecords {
  let loader: Promise<AppendPluginRecord | null> | null = null
  const load = (): Promise<AppendPluginRecord | null> => (loader ??= (async () => {
    try {
      const spec = '@deepseek-ai/dsh-session', mod = (await import(spec)) as { appendPluginRecord?: AppendPluginRecord }
      return typeof mod.appendPluginRecord === 'function' ? mod.appendPluginRecord : null
    } catch (e) { deps.log('translation records unavailable: ' + String(e)); return null }
  })())
  const appendRecordTo = async (sessionId: string, type: string, data: unknown, what: string): Promise<number | null> => {
    const session = deps.session(sessionId)
    if (session === undefined) return null
    const append = await load()
    if (append === null) { deps.log(`failed to ${what} ${type}: appendPluginRecord unavailable`); return null }
    try { const res = append(session, type, data); return typeof res === 'number' ? res : null }
    catch (e) { deps.log(`failed to ${what} ${type} via appendPluginRecord: ${String(e)}`); return null }
  }
  return {
    appendRecordTo,
    appendPluginRecordTo: (id, type, data) => appendRecordTo(id, type, data, 'append'),
    appendAcpNotice: (key, notice) => { if (key) void appendRecordTo(key, ACP_NOTICE_RECORD_TYPE, { ...notice, at: Date.now() }, 'append').catch(() => null) },
  }
}
