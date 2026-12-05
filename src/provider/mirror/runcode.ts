const RE_MIRROR_INV = /tools\['agy_tool'\]\((\{"run":.*?,"step":\d+\})\)/

export function buildMirrorRunCode(runId: string, eventIndex: number, toolName: string, brief?: string): { code: string; description: string } {
  return {
    code: `// dsh-agy-link mirror: replay recorded agy tool step ${eventIndex} (${toolName})\nawait tools['agy_tool'](${JSON.stringify({ run: runId, step: eventIndex })})`,
    description: brief ? `${brief} · ${toolName}` : toolName,
  }
}

export function parseMirrorInvocation(code: string): { run: string; step: number } | null {
  const m = RE_MIRROR_INV.exec(code)
  if (!m) return null
  try {
    const v = JSON.parse(m[1]!) as { run?: unknown; step?: unknown }
    return typeof v.run === 'string' && typeof v.step === 'number' ? { run: v.run, step: v.step } : null
  } catch { return null }
}
