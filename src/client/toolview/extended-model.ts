import { formatChecklistMarkdown, parseChecklistSteps, summarizeChecklist } from '../../common/checklist.ts';
import { translateOr } from '../i18n-bridge.ts';
import { extractImagePathsFromText, num, pick } from './args.ts';
import type { CardBadge, MirrorCardModel } from './types.ts';

const SUBAGENT_TOOLS = new Set(['invoke_subagent', 'define_subagent', 'manage_subagents', 'send_message']);
const BROWSER_TOOLS = new Set([
	'open_browser_url', 'navigate_page', 'take_screenshot', 'capture_browser_screenshot',
	'read_browser_page', 'click', 'click_element', 'fill', 'fill_form', 'type_text',
	'press_key', 'evaluate_script', 'list_pages', 'new_page', 'select_page', 'close_page',
	'wait_for', 'hover', 'drag', 'scroll', 'browser_subagent',
]);
const OK_RE = /^OK$/i;
const STEPS_PREFIX_RE = /^steps:\s+/i;
const FOCUS_PREFIX_RE = /^focus:\s+/i;
const BROWSER_SERVER_RE = /browser|chrome|playwright|puppeteer/i;
const PATH_SEP_RE = /[/\\]/;
const UNDERSCORE_RE = /_/g;

function pushBadge(out: CardBadge[], label: string | undefined, tone: CardBadge['tone'] = 'neutral'): void {
	const t = label?.trim();
	if (t) out.push({ label: t, tone });
}

export function classifyExtendedCard(
	tool: string, input: Record<string, unknown>, desc: string | undefined, out: string, raw: string, server?: string,
): MirrorCardModel | null {
	if (tool === 'update_steps' || tool === 'todo_write' || Array.isArray(input.steps)) {
		const steps = parseChecklistSteps(input, out);
		if (steps.length > 0 || tool === 'update_steps' || tool === 'todo_write') {
			const sum = summarizeChecklist(steps);
			const progress = translateOr('tv.checklistProgress', '{done}/{total} steps', { done: sum.done, total: sum.total });
			const inProgLabel = sum.inProgress > 0 ? translateOr('tv.checklistInProgress', '{count} in progress', { count: sum.inProgress }) : '';
			const detail = sum.activeTitle ? `${progress} · ${sum.activeTitle}` : (sum.inProgress > 1 ? `${progress} · ${inProgLabel}` : progress);
			const badges: CardBadge[] = [];
			pushBadge(badges, progress, sum.done === sum.total && sum.total > 0 ? 'ok' : (sum.inProgress > 0 ? 'accent' : 'neutral'));
			if (sum.inProgress > 0) pushBadge(badges, inProgLabel, 'accent');
			if (sum.skipped > 0) pushBadge(badges, translateOr('tv.checklistSkipped', '{count} skipped', { count: sum.skipped }));
			if (sum.failed > 0) pushBadge(badges, translateOr('tv.checklistFailed', '{count} failed', { count: sum.failed }), 'warn');
			const cleanDesc = desc ? desc.replace(STEPS_PREFIX_RE, '') : desc;
			return {
				kind: 'checklist', tool, server, title: steps.length > 0 ? detail : (cleanDesc ?? detail),
				checklist: steps, badges, output: out !== '' && !OK_RE.test(out.trim()) ? out : formatChecklistMarkdown(steps), raw,
			};
		}
	}

	if (tool === 'update_focus' || (typeof input.focus === 'string' && tool.includes('focus'))) {
		const focus = pick(input, 'focus', 'Focus', 'title', 'Title') ?? (desc ? desc.replace(FOCUS_PREFIX_RE, '') : desc);
		const badges: CardBadge[] = [];
		pushBadge(badges, translateOr('tv.focus', 'Focus'), 'accent');
		return {
			kind: 'focus', tool, server, title: focus || tool.replace(UNDERSCORE_RE, ' '), badges,
			...(focus ? { brief: focus } : {}), output: out !== '' && !OK_RE.test(out.trim()) ? out : '', raw,
		};
	}

	if (tool === 'swarm') {
		const action = pick(input, 'action', 'Action') ?? 'status';
		const name = pick(input, 'name', 'Name', 'title', 'Title');
		const n = num(input, 'n', 'N');
		const tasks = Array.isArray(input.tasks) ? input.tasks : undefined;
		const brief = pick(input, 'brief', 'Brief', 'title', 'Title');
		const badges: CardBadge[] = [];
		pushBadge(badges, action, 'accent');
		pushBadge(badges, name, 'ok');
		pushBadge(badges, pick(input, 'workspace', 'Workspace'));
		pushBadge(badges, pick(input, 'model', 'Model'));
		if (n !== undefined) pushBadge(badges, `×${n}`);
		else if (tasks) pushBadge(badges, `${tasks.length} tasks`);
		return { kind: 'swarm', tool, server, title: desc ?? (name ? `${action} · ${name}` : `swarm · ${action}`), badges, ...(brief ? { brief } : {}), output: out, raw };
	}

	if (tool === 'run_workflow') {
		const scriptPath = pick(input, 'ScriptPath', 'script_path', 'scriptPath');
		const script = pick(input, 'Script', 'script');
		const fileName = scriptPath?.split(PATH_SEP_RE).pop();
		const badges: CardBadge[] = [];
		pushBadge(badges, fileName ?? (script ? 'inline python' : undefined), 'accent');
		pushBadge(badges, pick(input, 'Cwd', 'cwd'));
		return {
			kind: 'workflow', tool, server, title: pick(input, 'Description', 'description') ?? desc ?? fileName ?? 'Python workflow',
			badges, ...(script ? { brief: script } : {}), ...(scriptPath ? { path: scriptPath } : {}), output: out, raw,
		};
	}

	if (tool === 'schedule') {
		const cron = pick(input, 'CronExpression', 'cron_expression', 'cron');
		const secs = num(input, 'DurationSeconds', 'duration_seconds');
		const cond = pick(input, 'TimerCondition', 'timer_condition');
		const prompt = pick(input, 'Prompt', 'prompt');
		const when = cron ? `cron: ${cron}` : (secs !== undefined ? `${secs}s timer` : 'schedule');
		const badges: CardBadge[] = [];
		pushBadge(badges, when, 'accent');
		if (input.IsDaemon === true || input.is_daemon === true) pushBadge(badges, 'daemon', 'ok');
		if (cond && cond !== 'never') pushBadge(badges, `cancel: ${cond}`);
		return { kind: 'schedule', tool, server, title: desc ?? when, badges, ...(prompt ? { brief: prompt } : {}), output: out, raw };
	}

	if (tool === 'manage_task') {
		const action = pick(input, 'Action', 'action') ?? 'list';
		const taskId = pick(input, 'TaskId', 'task_id');
		const taskInput = pick(input, 'Input', 'input');
		const badges: CardBadge[] = [];
		pushBadge(badges, action, action === 'kill' ? 'warn' : 'accent');
		pushBadge(badges, taskId);
		return { kind: 'task', tool, server, title: desc ?? (taskId ? `${action} · ${taskId}` : action), badges, ...(taskInput ? { brief: taskInput } : {}), output: out, raw };
	}

	if (SUBAGENT_TOOLS.has(tool)) {
		const role = pick(input, 'Role', 'role', 'Name', 'name');
		const typeName = pick(input, 'TypeName', 'typeName');
		const action = pick(input, 'Action', 'action');
		const recipient = pick(input, 'Recipient', 'recipient');
		const model = pick(input, 'Model', 'model');
		const workspace = pick(input, 'Workspace', 'workspace');
		const body = pick(input, 'Prompt', 'prompt', 'Message', 'message', 'Description', 'description');
		const title = desc ?? (role && typeName ? `${role} (${typeName})` : role ?? typeName ?? (recipient ? `→ ${recipient}` : action ? `${tool} · ${action}` : tool));
		const badges: CardBadge[] = [];
		if (tool !== 'invoke_subagent') pushBadge(badges, tool, 'accent');
		pushBadge(badges, action);
		pushBadge(badges, typeName);
		if (model && model !== 'inherit') pushBadge(badges, model);
		if (workspace && workspace !== 'inherit') pushBadge(badges, workspace, 'ok');
		pushBadge(badges, recipient);
		return { kind: 'subagent', tool, server, title, badges, ...(body ? { brief: body } : {}), output: out, raw };
	}

	if (BROWSER_TOOLS.has(tool) || (server !== undefined && BROWSER_SERVER_RE.test(server))) {
		const url = pick(input, 'Url', 'url', 'PageUrl', 'pageUrl');
		const selector = pick(input, 'Selector', 'selector', 'Element', 'element', 'Text', 'text', 'Value', 'value');
		const script = pick(input, 'Script', 'script', 'Function', 'function', 'Expression', 'expression');
		const images = extractImagePathsFromText(out);
		const badges: CardBadge[] = [];
		pushBadge(badges, tool, 'accent');
		pushBadge(badges, server);
		return {
			kind: 'browser', tool, server, title: desc ?? url ?? selector ?? tool.replace(UNDERSCORE_RE, ' '), badges,
			...(url ? { url } : {}), ...(script || selector ? { brief: script ?? selector } : {}),
			...(images[0] ? { imagePath: images[0], imagePaths: images } : {}), output: out, raw,
		};
	}
	return null;
}
