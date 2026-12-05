import { cleanToolOutput } from '../../common/tool-output.ts';
import { isImageFile } from '../images.ts';
import { extractImagePathsFromText, mirrorInfo, num, parsedArgsRaw, pick, resultText } from './args.ts';
import { unwrapToolPayload, type ToolPayload } from './payload.ts';
import { classifyExtendedCard } from './extended-model.ts';
import { relativize } from './format.ts';
import type { MirrorCardModel, ToolBlock } from './types.ts';

const TERMINAL_TOOLS = new Set(['run_command', 'bash', 'execute_command', 'ops_bash', 'sh', 'shell', 'pwsh', 'powershell', 'shell_command']);
const DIFF_TOOLS = new Set(['replace_file_content', 'edit_file', 'replace_in_file', 'edit', 'write_to_file', 'write_file', 'create_file', 'write', 'apply_patch']);
const READ_TOOLS = new Set(['read_file', 'view_file', 'read', 'open_file']);
const SEARCH_TOOLS = new Set(['find_by_name', 'glob', 'ops_glob', 'search_files', 'grep_search', 'search', 'ops_grep', 'search_file_content', 'grep', 'search_web', 'web_search']);
const LIST_TOOLS = new Set(['list_dir', 'ls', 'list_directory']);
const DELETE_TOOLS = new Set(['delete_file', 'remove_file', 'rm']);
const QUESTION_TOOLS = new Set(['ask_question', 'ask', 'question']);
const IMAGE_TOOLS = new Set(['generate_image', 'create_image', 'render_image']);

const IMAGE_GEN_RE = /image[-_\s]?gen/i;
const PATH_SEP_RE = /[/\\]/;
const GENERIC_DESC_RE = /^(file edit|editing file|write file|writing file|file write|edit file|editing|writing|file create|creating file)$/i;
const DSH_SERVER_RE = /^dsh(-tools)?(-\d+)?$/;
const CMD_TAIL_RE = /\s*·\s*.*$/;
const CMD_PROMPT_RE = /^\$\s*/;
const DSH_BADGE = [{ label: 'DSH', tone: 'accent' }] as const;

function buildImageModel(
	tool: string, server: string | undefined, input: Record<string, unknown>,
	desc: string | undefined, out: string, raw: string, fallbackName: string,
): MirrorCardModel {
	const paths = extractImagePathsFromText(out);
	const imageName = pick(input, 'ImageName', 'image_name', 'name') ?? fallbackName ?? (paths[0]?.split(PATH_SEP_RE).pop() || 'image');
	return {
		kind: 'image', tool, server, title: desc ?? `Generate Image · ${imageName}`,
		prompt: pick(input, 'Prompt', 'prompt') ?? '', imageName,
		aspectRatio: pick(input, 'AspectRatio', 'aspect_ratio') ?? '1:1',
		...(paths[0] ? { imagePath: paths[0], imagePaths: paths } : {}),
		output: out, raw,
	};
}

function buildCardModel(
	info: ReturnType<typeof mirrorInfo>, raw: string, payload: ToolPayload, cwd?: string, home?: string,
): MirrorCardModel {
	if (info === null) return { kind: 'generic', title: 'agy_tool', output: payload.text, raw };
	const { tool, input, server } = info;
	const out = payload.text;
	const desc = pick(input, 'Description', 'description', 'toolAction', 'toolSummary', 'Instruction', 'instruction');

	if (tool === 'invoke_subagent') {
		const role = pick(input, 'Role', 'role');
		const typeName = pick(input, 'TypeName', 'typeName');
		if ((typeName && IMAGE_GEN_RE.test(typeName)) || (role && IMAGE_GEN_RE.test(role))) {
			return buildImageModel(tool, server, input, desc, out, raw, '');
		}
	}
	const extended = classifyExtendedCard(tool, input, desc, out, raw, server);
	if (extended !== null) return extended;

	if (QUESTION_TOOLS.has(tool)) {
		const qRaw = input.questions ?? input.Questions;
		const questions = Array.isArray(qRaw) ? (qRaw as MirrorCardModel['questions'])! : [];
		return { kind: 'question', tool, server, title: questions[0]?.question ?? desc ?? 'Ask Question', output: out, questions, raw };
	}
	if (IMAGE_TOOLS.has(tool)) return buildImageModel(tool, server, input, desc, out, raw, 'image');
	if (TERMINAL_TOOLS.has(tool)) {
		const command = pick(input, 'CommandLine', 'command_line', 'command', 'cmd', 'Cmd')
			?? (desc?.startsWith('$ ') ? desc.replace(CMD_TAIL_RE, '').replace(CMD_PROMPT_RE, '') : undefined)
			?? JSON.stringify(input);
		const cwdVal = pick(input, 'Cwd', 'cwd', 'WorkingDirectory', 'working_directory', 'workdir', 'WorkDir') ?? cwd;
		const title = desc !== undefined && !desc.startsWith('$ ') && desc !== command ? desc + ' · ' + command : command;
		return { kind: 'terminal', tool, server, title, command, ...(cwdVal !== undefined ? { cwd: cwdVal } : {}), output: out };
	}
	if (DIFF_TOOLS.has(tool)) {
		const rawPath = pick(input, 'TargetFile', 'target_file', 'path', 'file_path', 'Path', 'FilePath', 'AbsolutePath', 'targetFile', 'filename', 'FileName') ?? 'file';
		const path = relativize(rawPath, cwd, home);
		const oldText = pick(input, 'TargetContent', 'target_content', 'old_string', 'oldText', 'OldString', 'OldText', 'targetContent') ?? null;
		const newText = pick(input, 'ReplacementContent', 'replacement_content', 'new_string', 'newText', 'content', 'NewString', 'NewText', 'Content', 'replacementContent', 'CodeContent', 'code_content', 'contents', 'FileContents', 'codeContent') ?? '';
		const action = (tool === 'write_to_file' || tool === 'write_file' || tool === 'create_file') ? 'Write' : 'Edit';
		const title = desc !== undefined && !GENERIC_DESC_RE.test(desc.trim()) && !desc.includes(path) ? `${action} ${path} · ${desc}` : `${action} ${path}`;
		return { kind: 'diff', tool, server, title, path: rawPath, oldText, newText, output: out };
	}
	if (READ_TOOLS.has(tool)) {
		const path = pick(input, 'AbsolutePath', 'absolute_path', 'TargetFile', 'target_file', 'path', 'file_path', 'filename', 'Path', 'FilePath', 'FileName', 'targetFile') ?? '';
		const offset = num(input, 'offset', 'Offset') ?? num(input, 'StartLine', 'start_line');
		const line = offset !== undefined ? (offset > 0 && (tool === 'view_file' || tool === 'read_file') ? offset : offset + 1) : undefined;
		const isImg = isImageFile(path);
		return {
			kind: isImg ? 'image' : 'read', tool, server,
			title: desc ? `${desc} · ${path}` : path !== '' ? 'Read ' + path : 'Read',
			path, output: out, isImage: isImg, imagePath: isImg ? path : undefined, prompt: desc,
			imageName: path.split(PATH_SEP_RE).pop() || 'image',
			...(path !== '' ? { location: { path, ...(line !== undefined ? { line } : {}) } } : {}),
		};
	}
	if (SEARCH_TOOLS.has(tool)) {
		const rawPat = input.query ?? input.Query ?? input.pattern ?? input.Pattern ?? input.regex ?? input.Regex ?? input.QueryString;
		const q = Array.isArray(rawPat) ? rawPat.join(', ') : (typeof rawPat === 'string' ? rawPat : '');
		return { kind: 'search', tool, server, title: desc ?? (q !== '' ? 'Search ' + q : 'Search'), output: out };
	}
	if (LIST_TOOLS.has(tool)) {
		const path = pick(input, 'DirectoryPath', 'directory_path', 'path', 'directory', 'Path', 'Directory', 'SearchDirectory', 'search_directory', 'AbsolutePath') ?? '';
		return { kind: 'list', tool, server, title: desc ?? (path !== '' ? 'List ' + path : 'List directory'), output: out };
	}
	if (DELETE_TOOLS.has(tool)) {
		const path = pick(input, 'TargetFile', 'target_file', 'path', 'file_path', 'Path', 'FilePath', 'AbsolutePath') ?? '';
		return { kind: 'delete', tool, server, title: desc ?? 'Delete ' + path, output: out };
	}
	return { kind: 'generic', tool, server, title: desc ?? (server ? `${server}: ${tool}` : (tool || 'agy_tool')), output: out, raw };
}

export function mirrorCardModel(block: ToolBlock, cwd?: string, home?: string): MirrorCardModel {
	const info = mirrorInfo(block);
	const raw = parsedArgsRaw(block);
	const payload = unwrapToolPayload(cleanToolOutput(info?.tool ?? '', resultText(block)).body);
	const model = buildCardModel(info, raw, payload, cwd, home);
	const needBadge = model.badges === undefined && model.server !== undefined && DSH_SERVER_RE.test(model.server);
	if (!needBadge && payload.images.length === 0) return model;
	return { ...model, ...(needBadge ? { badges: DSH_BADGE } : {}), ...(payload.images.length > 0 ? { images: payload.images } : {}) };
}
