import type { CallContext } from './call-context.ts'

export interface PurposePolicy {
  readonly aux: boolean; readonly pinLowEffort: boolean; readonly mirrorTools: boolean
  persistBinding(isTranslateSession: boolean): boolean
}

const BACKGROUND: PurposePolicy = { aux: true, pinLowEffort: true, mirrorTools: false, persistBinding: () => false }
const CHAT: PurposePolicy = { aux: false, pinLowEffort: false, mirrorTools: true, persistBinding: () => true }
const TRANSLATION: PurposePolicy = { aux: true, pinLowEffort: false, mirrorTools: false, persistBinding: (s) => s }
const HOST_AUX: PurposePolicy = { aux: true, pinLowEffort: false, mirrorTools: false, persistBinding: () => false }

const BY_PURPOSE = new Map<string, PurposePolicy>([
  ['chat', CHAT], ['compaction', BACKGROUND], ['session-title', BACKGROUND], ['translation', TRANSLATION], ['image', HOST_AUX],
])

export function purposePolicy(ctx: Pick<CallContext, 'purpose' | 'isReview'>): PurposePolicy {
  return ctx.isReview ? BACKGROUND : BY_PURPOSE.get(ctx.purpose) ?? HOST_AUX
}
