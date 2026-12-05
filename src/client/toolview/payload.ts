export interface ToolPayload {
	text: string;
	images: readonly string[];
	unwrapped: boolean;
}

const MAX_DEPTH = 5;
const MAX_IMAGES = 6;
const MAX_IMAGE_CHARS = 3_000_000;
const MAX_PRETTY_CHARS = 20_000;
const URI_RE = /^(data:|https?:\/\/)/;
const EMPTY_IMAGES: readonly string[] = [];

interface Collector { texts: string[]; images: string[]; imageChars: number; }

function addImage(out: Collector, src: string): void {
	if (out.images.length >= MAX_IMAGES || out.imageChars + src.length > MAX_IMAGE_CHARS) return;
	out.images.push(src);
	out.imageChars += src.length;
}

function imageSource(node: Record<string, unknown>): string | null {
	const data = node.data ?? node.Data;
	if (typeof data === 'string' && data !== '') {
		if (data.startsWith('data:')) return data;
		const mime = node.mimeType ?? node.mime_type ?? node.MimeType;
		return `data:${typeof mime === 'string' && mime !== '' ? mime : 'image/png'};base64,${data}`;
	}
	const uri = node.uri ?? node.url ?? node.Uri ?? node.Url;
	return typeof uri === 'string' && URI_RE.test(uri) ? uri : null;
}

function collect(node: unknown, depth: number, out: Collector): void {
	if (depth > MAX_DEPTH || node == null) return;
	if (Array.isArray(node)) { for (const item of node) collect(item, depth + 1, out); return; }
	if (typeof node === 'string') { if (node !== '') out.texts.push(node); return; }
	if (typeof node !== 'object') return;
	const rec = node as Record<string, unknown>;
	const type = typeof rec.type === 'string' ? rec.type : (typeof rec.Type === 'string' ? rec.Type : '');

	if (type === 'image' || type === 'Image') {
		const src = imageSource(rec);
		if (src !== null) addImage(out, src);
		else out.texts.push('[image]');
		return;
	}
	if (type === 'resource_link' || type === 'resource' || type === 'ResourceLink') {
		const name = rec.name ?? rec.Name ?? rec.title ?? rec.Title;
		const uri = rec.uri ?? rec.Uri ?? rec.resource;
		const label = typeof name === 'string' && name !== '' ? name : undefined;
		const href = typeof uri === 'string' && uri !== '' ? uri : undefined;
		if (label !== undefined || href !== undefined) out.texts.push(`[${label ?? 'resource'}] ${href ?? ''}`.trim());
		return;
	}
	if (type === 'terminal' || type === 'terminal_output') {
		const exit = rec.exitCode ?? rec.exit_code;
		if (typeof exit === 'number' && exit !== 0) out.texts.push(`[exit code ${exit}]`);
		const body = rec.output ?? rec.text ?? rec.content;
		if (body !== undefined) collect(body, depth + 1, out);
		return;
	}
	const content = rec.content ?? rec.Content;
	if (Array.isArray(content) || (content != null && typeof content === 'object')) {
		collect(content, depth + 1, out);
		return;
	}
	const results = rec.results ?? rec.Results;
	if (Array.isArray(results)) {
		for (const entry of results) collect((entry as { result?: unknown } | null)?.result ?? entry, depth + 1, out);
		return;
	}
	const text = rec.text ?? rec.Text;
	if (typeof text === 'string' && text !== '') { out.texts.push(text); return; }
	if (type === 'text' || type === 'Text') return;
	out.texts.push(JSON.stringify(rec, null, 2));
}

function prettyJson(trimmed: string, value: unknown): string | null {
	if (trimmed.length > MAX_PRETTY_CHARS || value == null || typeof value !== 'object') return null;
	let nl = 0;
	for (let i = trimmed.indexOf('\n'); i !== -1; i = trimmed.indexOf('\n', i + 1)) if (++nl > 3) return null;
	const pretty = JSON.stringify(value, null, 2);
	return pretty.length > MAX_PRETTY_CHARS || pretty === trimmed ? null : pretty;
}

export function unwrapToolPayload(text: string): ToolPayload {
	if (text === '') return { text, images: EMPTY_IMAGES, unwrapped: false };
	const trimmed = text.trim();
	const first = trimmed[0];
	if (first !== '{' && first !== '[') return { text, images: EMPTY_IMAGES, unwrapped: false };
	let value: unknown;
	try { value = JSON.parse(trimmed) as unknown; } catch { return { text, images: EMPTY_IMAGES, unwrapped: false }; }
	const out: Collector = { texts: [], images: [], imageChars: 0 };
	collect(value, 0, out);
	const joined = out.texts.join('\n').trim();
	const envelope = value != null && typeof value === 'object'
		&& (Array.isArray((value as { content?: unknown }).content) || Array.isArray((value as { results?: unknown }).results));
	if (joined === '' && out.images.length === 0) {
		if (envelope) return { text: '', images: EMPTY_IMAGES, unwrapped: true };
		const pretty = prettyJson(trimmed, value);
		return { text: pretty ?? text, images: EMPTY_IMAGES, unwrapped: pretty !== null };
	}
	return { text: joined, images: out.images, unwrapped: true };
}
