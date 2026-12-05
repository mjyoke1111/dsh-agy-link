import { injectStyleOnce } from './dom-observer.ts'
import { CDN_URLS, MERMAID_CSS, preferredMermaidTheme, type MermaidApi } from './mermaid-config.ts'

let loadPromise: Promise<MermaidApi | null> | null = null
let loadFailedAt = 0
const LOAD_RETRY_MS = 60_000

export function injectStyles(): void { injectStyleOnce('agy-mermaid-css', MERMAID_CSS) }

function loadScript(src: string): Promise<boolean> {
	return new Promise((resolve) => {
		const s = document.createElement('script')
		s.src = src; s.async = true
		let settled = false
		const done = (ok: boolean): void => {
			if (settled) return
			settled = true
			s.removeEventListener('load', onLoad); s.removeEventListener('error', onError)
			if (!ok) s.remove()
			resolve(ok)
		}
		const onLoad = () => done(true), onError = () => done(false)
		s.addEventListener('load', onLoad); s.addEventListener('error', onError)
		document.head.appendChild(s)
		setTimeout(() => done(false), 15_000)
	})
}

export async function loadMermaid(): Promise<MermaidApi | null> {
	if (typeof window === 'undefined') return null
	if (window.mermaid !== undefined) return window.mermaid
	if (loadPromise !== null) return loadPromise
	if (Date.now() - loadFailedAt < LOAD_RETRY_MS) return null
	loadPromise = (async () => {
		for (const url of CDN_URLS) {
			if (await loadScript(url) && window.mermaid !== undefined) {
				try {
					window.mermaid.initialize({
						startOnLoad: false, securityLevel: 'strict', theme: preferredMermaidTheme(),
						fontFamily: 'inherit', suppressErrorRendering: true, flowchart: { useMaxWidth: true, htmlLabels: false },
					})
				} catch {}
				return window.mermaid
			}
		}
		loadFailedAt = Date.now(); loadPromise = null
		return null
	})()
	return loadPromise
}
