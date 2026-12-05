export function collectAdvertisedModelIds(result: Record<string, unknown>): Set<string> {
  const ids = new Set<string>()
  const avail = result.models && typeof result.models === 'object' ? (result.models as Record<string, unknown>).availableModels : null
  if (!Array.isArray(avail)) return ids
  for (const entry of avail) {
    if (typeof entry === 'string' && entry !== '') ids.add(entry)
    else if (entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).modelId === 'string' && (entry as Record<string, unknown>).modelId !== '') {
      ids.add((entry as Record<string, unknown>).modelId as string)
    }
  }
  return ids
}
