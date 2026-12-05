export type MdInline =
	| { type: 'text'; text: string }
	| { type: 'code'; text: string }
	| { type: 'strong'; text: string }
	| { type: 'em'; text: string }
	| { type: 'del'; text: string }
	| { type: 'link'; text: string; href: string };

export type MdListItem = { inline: MdInline[]; checked: boolean | null; children: MdBlock[] };
export type MdBlock =
	| { type: 'paragraph'; inline: MdInline[] }
	| { type: 'heading'; level: number; inline: MdInline[] }
	| { type: 'code'; lang: string; text: string }
	| { type: 'list'; ordered: boolean; start: number; items: MdListItem[] }
	| { type: 'quote'; blocks: MdBlock[] }
	| { type: 'rule' }
	| { type: 'table'; header: MdInline[][]; rows: MdInline[][][] };

const INLINE_TOKEN = /`[^`\n]+`|\*\*(?=\S)[^*\n]*?(?<=\S)\*\*|__(?=\S)[^_\n]*?(?<=\S)__|~~(?=\S)[^~\n]*?(?<=\S)~~|\*(?=\S)[^*\n]*?(?<=\S)\*|_(?=\S)[^_\n]*?(?<=\S)_|\[[^\]\n]*\]\([^)\s]*\)/;
const LINK_RE = /^\[([^\]]*)\]\(([^)\s]*)\)$/;
const FENCE = /^\s*(```+|~~~+)\s*([\w+#.-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^\s*>\s?(.*)$/;
const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_DIVIDER = /^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-*:?\s*\|?\s*$/;
const TASK = /^\[([ xX])\]\s+(.*)$/;
const ORDERED_RE = /^\d/;
const CRLF_RE = /\r\n?/g;

export function parseInline(text: string): MdInline[] {
	const out: MdInline[] = [];
	let rest = text, guard = 0;
	while (rest !== '' && guard++ < 4000) {
		const m = INLINE_TOKEN.exec(rest);
		if (m === null) { out.push({ type: 'text', text: rest }); break; }
		const tok = m[0];
		if (m.index > 0) out.push({ type: 'text', text: rest.slice(0, m.index) });
		if (tok.startsWith('`')) out.push({ type: 'code', text: tok.slice(1, -1) });
		else if (tok.startsWith('**') || tok.startsWith('__')) out.push({ type: 'strong', text: tok.slice(2, -2) });
		else if (tok.startsWith('~~')) out.push({ type: 'del', text: tok.slice(2, -2) });
		else if (tok.startsWith('*') || tok.startsWith('_')) out.push({ type: 'em', text: tok.slice(1, -1) });
		else { const l = LINK_RE.exec(tok); out.push({ type: 'link', text: l?.[1] ?? tok, href: l?.[2] ?? '' }); }
		rest = rest.slice(m.index + tok.length);
	}
	return out;
}

function indentOf(line: string): number {
	let w = 0;
	for (let i = 0; i < line.length; i++) {
		const ch = line.charCodeAt(i);
		if (ch === 32) w += 1;
		else if (ch === 9) w += 4;
		else break;
	}
	return w;
}

function tableCells(line: string): string[] {
	const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
	const cells: string[] = [];
	let cur = '';
	for (let i = 0; i < trimmed.length; i++) {
		const ch = trimmed[i];
		if (ch === '\\' && trimmed[i + 1] === '|') { cur += '|'; i++; }
		else if (ch === '|') { cells.push(cur.trim()); cur = ''; }
		else cur += ch;
	}
	cells.push(cur.trim());
	return cells;
}

const isBlockStart = (line: string): boolean =>
	FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || LIST_ITEM.test(line);

export function parseMarkdown(text: string, baseIndent = 0): MdBlock[] {
	const lines = text.replace(CRLF_RE, '\n').split('\n');
	const blocks: MdBlock[] = [];
	for (let i = 0; i < lines.length; ) {
		const line = lines[i] ?? '';
		if (line.trim() === '') { i++; continue; }

		const fence = FENCE.exec(line);
		if (fence !== null) {
			const marker = fence[1] ?? '```', lang = fence[2] ?? '', body: string[] = [];
			for (i++; i < lines.length && !(lines[i] ?? '').trim().startsWith(marker); i++) body.push(lines[i] ?? '');
			i++;
			blocks.push({ type: 'code', lang, text: body.join('\n') });
			continue;
		}
		const heading = HEADING.exec(line);
		if (heading !== null) {
			blocks.push({ type: 'heading', level: Math.min(6, (heading[1] ?? '#').length), inline: parseInline((heading[2] ?? '').trim()) });
			i++; continue;
		}
		if (RULE.test(line)) { blocks.push({ type: 'rule' }); i++; continue; }

		if (line.includes('|') && TABLE_DIVIDER.test(lines[i + 1] ?? '')) {
			const header = tableCells(line).map(parseInline), rows: MdInline[][][] = [];
			for (i += 2; i < lines.length && (lines[i] ?? '').includes('|') && (lines[i] ?? '').trim() !== ''; i++) {
				rows.push(tableCells(lines[i] ?? '').map(parseInline));
			}
			blocks.push({ type: 'table', header, rows });
			continue;
		}
		const quote = QUOTE.exec(line);
		if (quote !== null) {
			const body: string[] = [];
			for (; i < lines.length; i++) {
				const inner = QUOTE.exec(lines[i] ?? '');
				if (inner === null) break;
				body.push(inner[1] ?? '');
			}
			blocks.push({ type: 'quote', blocks: parseMarkdown(body.join('\n'), baseIndent) });
			continue;
		}
		const item = LIST_ITEM.exec(line);
		if (item !== null) {
			const listIndent = indentOf(item[1] ?? '') + baseIndent;
			const ordered = ORDERED_RE.test(item[2] ?? '');
			const start = ordered ? Number.parseInt(item[2] ?? '1', 10) || 1 : 1;
			const items: MdListItem[] = [];
			while (i < lines.length) {
				const cur = lines[i] ?? '', hit = LIST_ITEM.exec(cur);
				if (hit === null || indentOf(cur) + baseIndent !== listIndent || ORDERED_RE.test(hit[2] ?? '') !== ordered) break;
				let rest = hit[3] ?? '', checked: boolean | null = null;
				const task = TASK.exec(rest);
				if (task !== null) { checked = (task[1] ?? ' ').toLowerCase() === 'x'; rest = task[2] ?? ''; }
				const body = [rest];
				for (i++; i < lines.length; i++) {
					const next = lines[i] ?? '';
					if (next.trim() === '') {
						const after = lines[i + 1] ?? '';
						if (LIST_ITEM.test(after) || indentOf(after) + baseIndent > listIndent) { body.push(''); continue; }
						break;
					}
					if (indentOf(next) + baseIndent <= listIndent) break;
					body.push(next.slice(Math.min(next.length, listIndent + 2)));
				}
				const [first, ...restLines] = body;
				const children = restLines.some((l) => l.trim() !== '') ? parseMarkdown(restLines.join('\n')) : [];
				items.push({ inline: parseInline(first ?? ''), checked, children });
			}
			blocks.push({ type: 'list', ordered, start, items });
			continue;
		}
		const para: string[] = [];
		for (; i < lines.length; i++) {
			const cur = lines[i] ?? '';
			if (cur.trim() === '' || isBlockStart(cur)) break;
			para.push(cur.trim());
		}
		blocks.push({ type: 'paragraph', inline: parseInline(para.join('\n')) });
	}
	return blocks;
}
