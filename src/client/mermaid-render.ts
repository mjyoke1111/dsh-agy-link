import { translateOr } from './i18n-bridge.ts'
import { isKnownNonMermaidLang, isMermaidBlock, isMermaidLang } from './mermaid-config.ts'
import { loadMermaid } from './mermaid-loader.ts'
import { isInteractionLocked } from './scroll-guard.ts'

const LANG_CLS_RE = /language-([\w-]+)/
const WS_RE = /\s+/
const LINE_SPLIT_RE = /\r?\n/
const FLOWCHART_RE = /^\s*(?:flowchart|graph)\b/i
const SUBGRAPH_RE = /^(\s*subgraph\s+)([^"[\]\n]+)$/i
const NODE_BRACKET_RE = /(\b[a-zA-Z0-9_\u4e00-\u9fa5]+)\[([^"\]\n]+)\]/g
const NODE_PAREN_RE = /(\b[a-zA-Z0-9_\u4e00-\u9fa5]+)\(([^")\n]+)\)/g
const BRACKET_SPECIAL_RE = /[><:：()]/
const PAREN_SPECIAL_RE = /[><:：[\]]/
const ARROW_RE = /-->|---|-\.->|==>|<--/
const PLACEHOLDERS = new Set(['', '代码块', 'code', 'code block'])
const STRAY_SEL = 'body > [id^="dagy-mmd"], body > [id^="iagy-mmd"], body > [id^="d_agy-mmd"], body > [id^="i_agy-mmd"], body > [id^="agy-mmd-"]'
const INVALID_SVG = ['class="error-icon"', 'class="error-text"', 'aria-roledescription="error"', 'viewBox="0 0 0 0"', 'viewBox="-8 -8 16 16"', 'max-width: 16px', 'max-width: 0px']

function fenceLang(block: HTMLElement): string {
	const code = block.querySelector('[data-code-block-content] code') ?? block.querySelector('[data-code-block-content] pre')
	const m = LANG_CLS_RE.exec(code?.getAttribute('class') ?? '')
	if (m?.[1]) return m[1].toLowerCase()
	const dataLang = (code?.getAttribute('data-language') ?? block.getAttribute('data-language') ?? '').trim().toLowerCase()
	if (dataLang !== '') return dataLang
	const info = block.querySelector('[data-code-block-banner] [class*="infostring"]') ?? block.querySelector('[data-code-block-banner] [class*="language"]')
	const infoText = (info?.textContent ?? '').trim().toLowerCase()
	if (!PLACEHOLDERS.has(infoText)) return infoText.split(WS_RE)[0] ?? ''
	const bannerText = (block.querySelector('[data-code-block-banner]')?.textContent ?? '').trim().toLowerCase()
	return !PLACEHOLDERS.has(bannerText) ? (bannerText.split(WS_RE)[0] ?? '') : ''
}

function readSource(block: HTMLElement): string {
	const el = block.querySelector('[data-code-block-content] code') ?? block.querySelector('[data-code-block-content] pre') ?? block.querySelector('[data-code-block-content]')
	return (el?.textContent ?? '').trim()
}

const dropIfOutside = (el: Element | null): void => {
	if (el && (typeof el.closest !== 'function' || !el.closest('[data-agy-mermaid-svg]'))) el.remove()
}

export function cleanupTempElements(id?: string): void {
	if (typeof document === 'undefined') return
	if (id) { dropIfOutside(document.getElementById('d' + id)); dropIfOutside(document.getElementById('i' + id)); dropIfOutside(document.getElementById(id)) }
	for (const s of Array.from(document.querySelectorAll<HTMLElement>(STRAY_SEL))) dropIfOutside(s)
}

export function repairMermaidSource(source: string): string {
	if (!FLOWCHART_RE.test(source)) return source
	return source.split(LINE_SPLIT_RE).map((line) => {
		let l = line
		const sub = SUBGRAPH_RE.exec(l)
		if (sub && /[: ：]/.test(sub[2]!)) l = `${sub[1]}"${sub[2]!.trim()}"`
		l = l.replace(NODE_BRACKET_RE, (m, id, text) => (BRACKET_SPECIAL_RE.test(text) ? `${id}["${text.trim()}"]` : m))
		l = l.replace(NODE_PAREN_RE, (m, id, text) => (PAREN_SPECIAL_RE.test(text) ? `${id}("${text.trim()}")` : m))
		if (ARROW_RE.test(l)) {
			let inQuote = false, inBracket = 0, inPipe = false, out = ''
			for (let i = 0; i < l.length; i++) {
				const ch = l[i]!
				if (ch === '"' && (i === 0 || l[i - 1] !== '\\')) { inQuote = !inQuote; out += ch }
				else if (!inQuote && ch === '|') { inPipe = !inPipe; out += ch }
				else if (!inQuote && !inPipe && (ch === '[' || ch === '(' || ch === '{')) { inBracket++; out += ch }
				else if (!inQuote && !inPipe && (ch === ']' || ch === ')' || ch === '}')) { if (inBracket > 0) inBracket--; out += ch }
				else out += (!inQuote && !inPipe && inBracket === 0 && ch === '+') ? '&' : ch
			}
			l = out
		}
		return l
	}).join('\n')
}

export function isInvalidOrCollapsedSvg(svg: string | null | undefined): boolean {
	return !svg || svg.trim() === '' || INVALID_SVG.some((p) => svg.includes(p))
}

let renderChain: Promise<void> = Promise.resolve()
export function enqueueMermaidRender<T>(task: () => Promise<T>): Promise<T> {
	const run = renderChain.then(task, task)
	renderChain = run.then(() => undefined, () => undefined)
	return run
}

let renderSeq = 0
let scanTimer: ReturnType<typeof setTimeout> | null = null

async function renderInto(block: HTMLElement, source: string, lang = ''): Promise<void> {
	block.querySelector('[data-agy-mermaid-svg]')?.remove()
	const mount = document.createElement('div')
	mount.setAttribute('data-agy-mermaid-svg', '1')
	block.appendChild(mount)
	await enqueueMermaidRender(async () => {
		const api = await loadMermaid()
		if (api === null) {
			block.setAttribute('data-agy-mermaid', 'error')
			mount.setAttribute('data-agy-mermaid-error', '1')
			mount.textContent = 'Mermaid renderer unavailable (offline). Diagram source stays below.'
			return
		}
		const id = 'agy-mmd-' + (++renderSeq)
		let targetSource = source
		try {
			if (typeof api.parse === 'function') {
				try { await api.parse(targetSource) } catch (parseErr) {
					const repaired = repairMermaidSource(targetSource)
					if (repaired === targetSource) throw parseErr
					try { await api.parse(repaired); targetSource = repaired } catch { throw parseErr }
				}
			} else targetSource = repairMermaidSource(targetSource)
			const { svg } = await api.render(id, targetSource)
			if (isInvalidOrCollapsedSvg(svg)) throw new Error('Mermaid returned an empty or invalid diagram')
			mount.innerHTML = ''
			const toolbar = document.createElement('div'); toolbar.className = 'agy-mermaid-toolbar'
			const toggleBtn = document.createElement('button')
			toggleBtn.type = 'button'; toggleBtn.className = 'agy-mermaid-toggle'
			toggleBtn.textContent = translateOr('mermaid.viewSource', 'View source')
			toggleBtn.title = translateOr('mermaid.toggle', 'Switch between the diagram and its source')
			toggleBtn.addEventListener('click', (ev) => {
				ev.preventDefault(); ev.stopPropagation()
				const isSrc = block.getAttribute('data-agy-mermaid-view') === 'source'
				if (isSrc) { block.removeAttribute('data-agy-mermaid-view'); toggleBtn.textContent = translateOr('mermaid.viewSource', 'View source') }
				else { block.setAttribute('data-agy-mermaid-view', 'source'); toggleBtn.textContent = translateOr('mermaid.viewDiagram', 'View diagram') }
			})
			toolbar.appendChild(toggleBtn)
			const bodyDiv = document.createElement('div'); bodyDiv.className = 'agy-mermaid-body'; bodyDiv.innerHTML = svg
			mount.appendChild(toolbar); mount.appendChild(bodyDiv)
			block.setAttribute('data-agy-mermaid', 'done')
		} catch {
			if (!isMermaidLang(lang)) { mount.remove(); block.setAttribute('data-agy-mermaid', 'fallback') }
			else {
				block.setAttribute('data-agy-mermaid', 'error')
				mount.innerHTML = '<div class="agy-mermaid-warn">' + translateOr('mermaid.parseFailed', '⚠️ This Mermaid diagram could not be rendered; the source is kept below.') + '</div>'
			}
		} finally { cleanupTempElements(id) }
	})
	scheduleScan()
}

export function scheduleScan(delayMs = 150): void {
	if (isInteractionLocked() || scanTimer !== null) return
	scanTimer = setTimeout(() => { scanTimer = null; if (!isInteractionLocked()) scan() }, delayMs)
}

export function sourceSignature(source: string): string {
	let h = 5381
	for (let i = 0; i < source.length; i++) h = ((h << 5) + h + source.charCodeAt(i)) | 0
	return source.length + ':' + (h >>> 0).toString(36)
}

export type MermaidScanAction = 'skip' | 'wait' | 'render'

export function mermaidScanAction(state: string | null, renderedSig: string | null, pendingSig: string | null, sig: string): MermaidScanAction {
	if (state === 'busy' || renderedSig === sig) return 'skip'
	return renderedSig === null || pendingSig === sig ? 'render' : 'wait'
}

export function scan(): void {
	if (typeof document === 'undefined' || isInteractionLocked()) return
	cleanupTempElements()
	for (const block of Array.from(document.querySelectorAll<HTMLElement>('.md-code-block:not([data-agy-mermaid-skip="true"])'))) {
		const lang = fenceLang(block)
		if (isKnownNonMermaidLang(lang)) { block.setAttribute('data-agy-mermaid-skip', 'true'); continue }
		const source = readSource(block)
		if (source === '') continue
		if (!isMermaidBlock(lang, source)) { if (source.includes('\n')) block.setAttribute('data-agy-mermaid-skip', 'true'); continue }
		const sig = sourceSignature(source)
		const action = mermaidScanAction(block.getAttribute('data-agy-mermaid'), block.getAttribute('data-agy-mermaid-sig'), block.getAttribute('data-agy-mermaid-pending'), sig)
		if (action === 'skip') continue
		if (action === 'wait') { block.setAttribute('data-agy-mermaid-pending', sig); scheduleScan(); continue }
		block.removeAttribute('data-agy-mermaid-pending')
		block.setAttribute('data-agy-mermaid-sig', sig)
		block.setAttribute('data-agy-mermaid', 'busy')
		void renderInto(block, source, lang)
	}
}

export function cancelScheduledScan(): void { if (scanTimer !== null) { clearTimeout(scanTimer); scanTimer = null } }
