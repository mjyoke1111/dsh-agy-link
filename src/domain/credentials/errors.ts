export class AbortedWaitError extends Error { constructor(message: string) { super(message); this.name = 'AbortedWaitError' } }
export class WaitTimeoutError extends Error { constructor(message: string) { super(message); this.name = 'WaitTimeoutError' } }
export type SlotErrorTarget = 'primary' | 'account'
export class SlotUnavailableError extends Error {
  readonly target: SlotErrorTarget
  constructor(message: string, target: SlotErrorTarget = 'account') { super(message); this.name = 'SlotUnavailableError'; this.target = target }
}
