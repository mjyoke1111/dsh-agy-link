import { observeBodyMutations } from './dom-observer.ts'
import { injectStyles } from './mermaid-loader.ts'
import { cancelScheduledScan, cleanupTempElements, scan, scheduleScan } from './mermaid-render.ts'
import { onScrollSettle } from './scroll-guard.ts'

export { MERMAID_CSS, looksLikeMermaidSource, isMermaidBlock, isMermaidFence } from './mermaid-config.ts'
export { cleanupTempElements, repairMermaidSource, isInvalidOrCollapsedSvg, enqueueMermaidRender, sourceSignature, mermaidScanAction } from './mermaid-render.ts'
export type { MermaidScanAction } from './mermaid-render.ts'

let unbindBody: (() => void) | null = null
let unbindMermaidSettle: (() => void) | null = null

export function installMermaidRendering(): () => void {
	if (typeof window === 'undefined' || typeof document === 'undefined') return () => {}
	disposeMermaidRendering()
	injectStyles()
	cleanupTempElements()
	unbindBody = observeBodyMutations(() => scheduleScan(150), () => { cleanupTempElements(); scan() })
	unbindMermaidSettle = onScrollSettle(() => scheduleScan(160))
	return disposeMermaidRendering
}

export function disposeMermaidRendering(): void {
	unbindBody?.(); unbindBody = null
	unbindMermaidSettle?.(); unbindMermaidSettle = null
	cancelScheduledScan()
}
