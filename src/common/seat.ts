export type SeatRole = 'planner' | 'executor' | 'unknown'
export const isPlannerModel = (model: string): boolean => /orchestrator/i.test(model)
export const seatForModel = (model: string): SeatRole => { const id = model.trim(); return !id ? 'unknown' : isPlannerModel(id) ? 'planner' : 'executor' }
export const shortModelName = (model: string): string =>
  model.trim().toLowerCase().replace(/^gemini-/, '').replace(/-agy$/, '').replace(/^pro-orchestrator-?/, 'orchestrator ').replace(/-/g, ' ').trim()
