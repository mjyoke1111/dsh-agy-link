const SESSION_KEYS = ['key', 'sessionId', 'id'] as const;
let ctxRef: unknown = null;

export function setServicesContext(ctx: unknown): void { ctxRef = ctx; }
export function servicesContext(): unknown { return ctxRef; }

export function serviceOf<T>(ctx: unknown, name: string): T | undefined {
  const c = ctx as { get?: (key: string) => unknown; reflect?: { get?: (key: string, strict?: boolean) => unknown } } & Record<string, unknown>;
  if (c === null || c === undefined) return undefined;
  try {
    const v = c.reflect?.get?.(name, false);
    if (v !== undefined && v !== null) return v as T;
  } catch { /* fall through */ }
  try {
    const v = c.get?.(name);
    if (v !== undefined && v !== null) return v as T;
  } catch { /* fall through */ }
  try {
    const v = c[name];
    return v === undefined || v === null ? undefined : (v as T);
  } catch { return undefined; }
}

export function currentSessionId(ctx: unknown): string {
  const value = serviceOf<{ current?: { value?: Record<string, unknown> } }>(ctx, 'uiSession')?.current?.value;
  if (value !== undefined && value !== null) {
    for (const key of SESSION_KEYS) {
      const id = value[key];
      if (typeof id === 'string' && id !== '') return id;
    }
  }
  const byId = serviceOf<{ list?: { getSnapshot?: () => { byId?: Record<string, unknown> } } }>(ctx, 'sessions')?.list?.getSnapshot?.()?.byId;
  if (byId !== undefined && byId !== null) {
    const ids = Object.keys(byId);
    if (ids.length === 1 && ids[0] !== undefined) return ids[0];
  }
  return '';
}
