const MIRROR_UNKNOWN_TOOL_RE = /^\s*(?:Error:\s*)?unknown tool\s+["'`]?agy_tool["'`]?(?:\s*:|\s*$)/i
export const MIRROR_TOOL_RELOAD_NOTICE = 'Step already executed in agy (result replay skipped during bridge reload — not a tool error).'
export const isMirrorToolNotFoundText = (text: string): boolean => Boolean(text && MIRROR_UNKNOWN_TOOL_RE.test(text.trim()))
