import { h } from './react.ts';
import { parseInline, parseMarkdown, type MdBlock, type MdInline, type MdListItem } from './markdown-parse.ts';

export { parseInline, parseMarkdown };
export type { MdBlock, MdInline, MdListItem };

const ROOT_PROPS = { className: 'agy-md' };
const INLINE_PROPS = { className: 'agy-md agy-md-inline' };
const LANG_PROPS = { className: 'agy-md-lang' };
const CHECK_ON = { className: 'agy-md-check', 'data-checked': 'true' };
const CHECK_OFF = { className: 'agy-md-check', 'data-checked': 'false' };

function renderInlineTokens(tokens: readonly MdInline[], p: string): unknown[] {
	return tokens.map((tok, i) => {
		const key = p + '-' + i;
		if (tok.type === 'text') return tok.text;
		if (tok.type === 'link') return h('span', { key, className: 'agy-md-link', title: tok.href }, tok.text);
		return h(tok.type, { key }, tok.text);
	});
}

function renderItem(item: MdListItem, key: string): unknown {
	return h('li', { key, className: item.checked === null ? undefined : 'agy-md-task' },
		item.checked === null ? null : h('span', item.checked ? CHECK_ON : CHECK_OFF, item.checked ? '✓' : '○'),
		...renderInlineTokens(item.inline, key + '-i'),
		item.children.length > 0 ? renderBlocks(item.children, key + '-c') : null);
}

function renderBlock(block: MdBlock, key: string): unknown {
	switch (block.type) {
		case 'heading': return h('h' + block.level, { key }, ...renderInlineTokens(block.inline, key));
		case 'code': return h('pre', { key, className: 'agy-md-code' }, block.lang ? h('span', LANG_PROPS, block.lang) : null, h('code', null, block.text));
		case 'list': return h(block.ordered ? 'ol' : 'ul', { key, start: block.ordered && block.start !== 1 ? block.start : undefined }, ...block.items.map((it, i) => renderItem(it, key + '-' + i)));
		case 'quote': return h('blockquote', { key }, ...renderBlocks(block.blocks, key));
		case 'rule': return h('hr', { key });
		case 'table': return h('table', { key, className: 'agy-md-table' },
			h('thead', null, h('tr', null, ...block.header.map((c, i) => h('th', { key: 'h' + i }, ...renderInlineTokens(c, key + 'h' + i))))),
			h('tbody', null, ...block.rows.map((r, ri) => h('tr', { key: 'r' + ri }, ...r.map((c, ci) => h('td', { key: 'c' + ci }, ...renderInlineTokens(c, key + 'r' + ri + 'c' + ci)))))));
		default: return h('p', { key }, ...renderInlineTokens(block.inline, key));
	}
}

const renderBlocks = (blocks: readonly MdBlock[], p: string): unknown[] => blocks.map((b, i) => renderBlock(b, p + '-' + i));
export const renderMarkdown = (text: string): unknown => h('div', ROOT_PROPS, ...renderBlocks(parseMarkdown(text), 'md'));
export const renderInline = (text: string): unknown => h('span', INLINE_PROPS, ...renderInlineTokens(parseInline(text), 'in'));

export const MARKDOWN_CSS = `
.agy-md { font-size: var(--dsw-font-markdown-base-font-size, 13.5px); line-height: var(--dsw-font-markdown-base-line-height, 22px); color: var(--dsw-alias-label-primary, #1a1c21); overflow-wrap: break-word; }
.agy-md-inline { display: inline; font-size: inherit; line-height: inherit; }
.agy-md > :first-child { margin-top: 0; }
.agy-md > :last-child { margin-bottom: 0; }
.agy-md p { margin: 0 0 8px 0; white-space: pre-wrap; }
.agy-md h1, .agy-md h2, .agy-md h3, .agy-md h4, .agy-md h5, .agy-md h6 { margin: 14px 0 6px 0; font-weight: 600; line-height: 1.4; color: var(--dsw-alias-label-primary, #1a1c21); }
.agy-md h1 { font-size: 1.3em; } .agy-md h2 { font-size: 1.2em; } .agy-md h3 { font-size: 1.1em; } .agy-md h4, .agy-md h5, .agy-md h6 { font-size: 1em; }
.agy-md ul, .agy-md ol { margin: 0 0 8px 0; padding-left: 20px; }
.agy-md li { margin: 2px 0; } .agy-md li > ul, .agy-md li > ol { margin: 2px 0 0 0; }
.agy-md li.agy-md-task { list-style: none; margin-left: -16px; }
.agy-md .agy-md-check { display: inline-block; width: 14px; margin-right: 4px; color: var(--dsw-alias-label-tertiary, #8a8f98); }
.agy-md .agy-md-check[data-checked="true"] { color: var(--dsw-alias-state-success-primary, #22c55e); }
.agy-md code { font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: .9em; padding: 1px 4px; border-radius: 4px; background: var(--dsw-alias-markdown-inline-code, rgba(127,127,127,.16)); }
.agy-md pre { position: relative; margin: 0 0 8px 0; padding: 8px 10px; overflow-x: auto; border: 0.5px solid var(--dsw-alias-border-l1, rgba(127,127,127,.2)); border-radius: 6px; background: var(--dsw-alias-markdown-code-block, rgba(127,127,127,.06)); }
.agy-md pre code { background: transparent; padding: 0; font-size: 12.5px; }
.agy-md .agy-md-lang { display: block; margin-bottom: 4px; font-size: 10px; letter-spacing: .06em; text-transform: uppercase; color: var(--dsw-alias-label-tertiary, #8a8f98); }
.agy-md blockquote { margin: 0 0 8px 0; padding: 2px 0 2px 10px; border-left: 2px solid var(--dsw-alias-border-l2, rgba(127,127,127,.28)); color: var(--dsw-alias-label-secondary, #4a4c55); }
.agy-md hr { margin: 10px 0; border: 0; border-top: 0.5px dashed var(--dsw-alias-border-l2, rgba(127,127,127,.28)); }
.agy-md table { margin: 0 0 8px 0; border-collapse: collapse; font-size: 12.5px; }
.agy-md th, .agy-md td { padding: 4px 8px; text-align: left; vertical-align: top; border: 0.5px solid var(--dsw-alias-border-l1, rgba(127,127,127,.2)); }
.agy-md th { background: var(--dsw-alias-markdown-code-block-banner, rgba(127,127,127,.05)); font-weight: 600; }
.agy-md .agy-md-link { color: var(--dsw-alias-state-business-primary, #2563eb); text-decoration: underline; text-underline-offset: 2px; cursor: help; }
`;

const STYLE_ID = 'dsh-agy-link-markdown-css';

export function injectMarkdownStyles(): void {
	const doc = (globalThis as { document?: { getElementById(id: string): unknown; createElement(tag: string): { id: string; textContent: string }; head?: { appendChild(node: unknown): void } | null; documentElement?: { appendChild(node: unknown): void } | null } }).document;
	if (!doc) return;
	const existing = doc.getElementById(STYLE_ID) as { textContent?: string } | null | undefined;
	if (existing) { if (existing.textContent !== MARKDOWN_CSS) existing.textContent = MARKDOWN_CSS; return; }
	const st = doc.createElement('style');
	st.id = STYLE_ID; st.textContent = MARKDOWN_CSS;
	(doc.head ?? doc.documentElement)?.appendChild(st);
}
injectMarkdownStyles();
