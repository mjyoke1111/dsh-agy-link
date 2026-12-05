export function parsePrintTimeoutMinutes(raw: string | undefined, fallbackMs = 3_600_000, defaultMinutes = 60): number {
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase()
    if (s) {
      if (/^\d+(?:\.\d+)?$/.test(s)) { const m = Number(s); if (Number.isFinite(m) && m > 0) return Math.max(1, Math.ceil(m)) }
      let totalMs = 0, matchedLen = 0
      for (const m of s.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
        matchedLen += m[0].length
        const n = Number(m[1]), u = m[2]
        if (Number.isFinite(n)) totalMs += n * (u === 'h' ? 3_600_000 : u === 'm' ? 60_000 : u === 's' ? 1_000 : 1)
      }
      if (matchedLen === s.length && totalMs > 0) return Math.max(1, Math.ceil(totalMs / 60_000))
    }
  }
  return Number.isFinite(fallbackMs) && fallbackMs > 0 ? Math.max(1, Math.ceil(fallbackMs / 60_000)) : defaultMinutes
}
