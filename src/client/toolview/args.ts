import { isMirrorToolNotFoundText } from '../../common/mirror-error.ts';
import type { RunningCallBlock, ToolBlock, ToolResultBlock } from './types.ts';

const MCP_META_RE = /^(call_mcp_tool|callMcpTool|call_mcp|mcp_call)$/i;
const BRIDGE_RE = /^mcp_([A-Za-z0-9][A-Za-z0-9._-]*?)_([A-Za-z][A-Za-z0-9_:.-]*)$/;
const AGY_TOOL_RE = /\bagy_tool\b/i;
const WIN_DRIVE_RE = /^\/[A-Za-z]:/;
const CARD_IMAGE_PATH_RE = /(?<![\w:/])(?:file:\/\/\/?)?(?:[A-Za-z]:[\\/]|\\\\wsl\.localhost\\|\/|~\/)[^\s"'`<>|)\]]+?\.(?:png|jpe?g|webp|gif|bmp|avif)\b/gi;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isQuoted = (s: string): boolean => (s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"));

export function parsedArgsRaw(block: ToolBlock): string {
	const settled = block as ToolResultBlock;
	if ('call' in settled && settled.call !== null && typeof settled.call.argsRaw === 'string') return settled.call.argsRaw;
	const running = block as RunningCallBlock;
	return typeof running.argsRaw === 'string' ? running.argsRaw : '';
}

export function parseArgs(block: ToolBlock): Record<string, unknown> | null {
	const raw = parsedArgsRaw(block);
	if (raw === '') return null;
	try {
		const v = JSON.parse(raw) as unknown;
		return isObj(v) ? v : null;
	} catch { return null; }
}

export function cleanString(val: unknown): string {
	if (typeof val !== 'string') return '';
	const s = val.trim();
	return isQuoted(s) ? s.slice(1, -1).trim() : s;
}

export function parseInnerArgs(raw: unknown): Record<string, unknown> {
	if (raw == null) return {};
	if (isObj(raw)) return raw;
	if (typeof raw === 'string') {
		let s = raw.trim();
		if (isQuoted(s)) {
			try {
				const u = JSON.parse(s) as unknown;
				if (typeof u === 'string') s = u.trim();
			} catch { /* ignore */ }
		}
		try {
			const parsed = JSON.parse(s) as unknown;
			return isObj(parsed) ? parsed : { value: parsed };
		} catch { return { value: raw }; }
	}
	return { value: raw };
}

export function cleanResultText(text: string): string { return text; }

export function pick(input: Record<string, unknown>, ...keys: string[]): string | undefined {
	for (const k of keys) {
		const v = input[k];
		if (typeof v === 'string' && v !== '') return v;
	}
	return undefined;
}

export function num(input: Record<string, unknown>, ...keys: string[]): number | undefined {
	for (const k of keys) {
		const v = input[k];
		if (typeof v === 'number' && Number.isFinite(v)) return v;
	}
	return undefined;
}

export function mirrorInfo(block: ToolBlock): { tool: string; input: Record<string, unknown>; server?: string } | null {
	const a = parseArgs(block);
	const rawTool = a && typeof a.tool === 'string' ? a.tool : '';
	if (!a || rawTool === '') return null;
	let tool = rawTool;
	let input: Record<string, unknown> = a.input == null ? {} : parseInnerArgs(a.input);
	let server = typeof a.server === 'string' && a.server !== '' ? cleanString(a.server) : undefined;

	if (MCP_META_RE.test(tool)) {
		const s = pick(input, 'ServerName', 'server_name', 'serverName', 'server');
		if (s) server = cleanString(s);
		const innerTool = pick(input, 'ToolName', 'tool_name', 'toolName', 'name', 'tool');
		if (innerTool) {
			tool = cleanString(innerTool);
			input = parseInnerArgs(input.Arguments ?? input.arguments ?? input.args ?? input.parameters ?? input.params ?? input.input);
		}
	} else if (tool.startsWith('mcp__')) {
		const parts = tool.slice(5).split('__');
		if (parts.length >= 2) {
			server = parts[0];
			tool = parts.slice(1).join('__');
		}
	} else {
		const bridge = BRIDGE_RE.exec(tool);
		if (bridge !== null) {
			server = bridge[1]!;
			tool = bridge[2]!;
		}
	}
	return { tool, input, ...(server ? { server } : {}) };
}

export function resultText(block: ToolBlock): string {
	const content = (block as ToolResultBlock).content;
	if (!Array.isArray(content) || content.length === 0) return '';
	if (content.length === 1) {
		const b = content[0] as { type?: string; text?: unknown } | undefined;
		return b?.type === 'text' && typeof b.text === 'string' ? b.text : '';
	}
	const parts: string[] = [];
	for (const b of content) {
		if (b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
	}
	return parts.join('\n');
}

export function isSettled(block: ToolBlock): boolean {
	return block.kind === 'tool-result' || 'content' in block;
}

export function isError(block: ToolBlock): boolean {
	const s = block as ToolResultBlock;
	return s.isError === true || s.error != null;
}

export function isTransientMirrorToolNotFound(block: ToolBlock): boolean {
	if (!isError(block)) return false;
	const text = resultText(block);
	return isMirrorToolNotFoundText(text) || ((block as ToolResultBlock).error?.code === 'UNKNOWN_TOOL' && AGY_TOOL_RE.test(text));
}

export function extractImagePathsFromText(text: string): string[] {
	if (!text) return [];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const m of text.matchAll(CARD_IMAGE_PATH_RE)) {
		let p = m[0].trim();
		if (p.startsWith('file://')) {
			p = p.slice(7);
			if (WIN_DRIVE_RE.test(p)) p = p.slice(1);
		}
		if (p !== '' && !seen.has(p)) { seen.add(p); out.push(p); }
	}
	return out;
}
