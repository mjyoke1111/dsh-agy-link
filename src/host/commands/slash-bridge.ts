import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { writeFileAtomicSync } from '../../common/atomic-write.ts'
import { stateDir } from '../../common/config.ts'
import { isGeminiFamilyModel, PREFERRED_GEMINI_FLASH, PREFERRED_GEMINI_HYDROGEN } from '../../common/model-lineup.ts'
import { err, ok, type CommandContext, type CommandDeps } from './shared.ts'
import { extractLiveRunProgress, parseJsonPayload, resolveSessionContext } from './slash-context.ts'

export interface ForkCheckpoint {
  id: string; conversationId: string; bindingKey: string; model?: string; lastMessageCount?: number
  sentImageIds?: readonly string[]; label?: string; createdAt: number
}

const MAX_FORKS_PER_SESSION = 20
const LEARN_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['kind', 'name', 'summary', 'content'],
  properties: { kind: { type: 'string', enum: ['skill', 'rule'] }, name: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$' }, summary: { type: 'string' }, content: { type: 'string' } },
}

function extractAfterSub(ctx: CommandContext, sub: string): string {
  const raw = (ctx.raw ?? '').trim()
  if (raw) {
    const stripped = raw.replace(/^\/agy\s+/i, '').trim()
    const re = new RegExp(`^${sub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*`, 'i')
    if (re.test(stripped)) return stripped.replace(re, '').trim()
  }
  return ctx.parts.slice(1).join(' ').trim()
}

function resolveSideModel(deps: CommandDeps, preferBtw = false): string {
  if (preferBtw) { const b = (deps.cfg().btwModel ?? '').trim(); if (b) return b }
  const explicit = deps.cfg().defaultModel.trim()
  if (explicit) return explicit
  const cat = deps.catalog?.()?.get?.()
  if (cat?.source === 'discovered' && cat.models.length > 0) {
    if (cat.models.some((m) => m.id === PREFERRED_GEMINI_HYDROGEN)) return PREFERRED_GEMINI_HYDROGEN
    if (cat.models.some((m) => m.id === PREFERRED_GEMINI_FLASH)) return PREFERRED_GEMINI_FLASH
    return cat.models.find((m) => isGeminiFamilyModel(m.id))?.id ?? cat.models[0]!.id
  }
  return PREFERRED_GEMINI_HYDROGEN
}

function readForkStore(file: string): Record<string, ForkCheckpoint[]> {
  try {
    const p = JSON.parse(readFileSync(file, 'utf8'))
    return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, ForkCheckpoint[]>) : {}
  } catch { return {} }
}

function saveForkCheckpoint(file: string, key: string, cp: ForkCheckpoint): void {
  mkdirSync(dirname(file), { recursive: true })
  const data = readForkStore(file)
  data[key] = [cp, ...(Array.isArray(data[key]) ? data[key]! : [])].slice(0, MAX_FORKS_PER_SESSION)
  writeFileAtomicSync(file, JSON.stringify(data, null, 2))
}

function findBindings(deps: CommandDeps, sessionId?: string): Array<[string, NonNullable<ReturnType<ReturnType<CommandDeps['store']>['get']>>]> {
  return Object.entries(deps.store().all())
    .filter(([k, v]) => v !== undefined && (!sessionId || k === sessionId || k.startsWith(`${sessionId}:`)))
    .sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0))
}

function dropBindings(deps: CommandDeps, sessionId?: string): number {
  const store = deps.store(), matches = findBindings(deps, sessionId)
  if (!sessionId && matches.length) { store.delete(matches[0]![0]); return 1 }
  for (const [k] of matches) store.delete(k)
  return matches.length
}

async function runSide(deps: CommandDeps, ctx: CommandContext, opts: { prompt: string; cwd: string; effort: string; preferBtw?: boolean; schema?: unknown }) {
  return deps.runOnce!({
    prompt: opts.prompt, mode: 'default', disableSlashCommands: true, cwd: opts.cwd,
    model: resolveSideModel(deps, opts.preferBtw), effort: opts.effort,
    ...(opts.schema ? { schema: opts.schema } : {}),
    ...(ctx.invocation?.signal ? { signal: ctx.invocation.signal } : {}),
  })
}

async function handleBtw(deps: CommandDeps, ctx: CommandContext): Promise<CommandResult> {
  const question = extractAfterSub(ctx, 'btw')
  if (!question) return err('Usage: /agy btw <side question>')
  if (!deps.runOnce) return err('One-shot agy runner is not configured in this host.')
  const { sessionId, workspaceRoot, historyText } = resolveSessionContext(deps, ctx)
  const liveProgress = extractLiveRunProgress(deps, sessionId)
  const prompt = [
    'Answer this quick side question directly and concisely based on the session context and live progress below.',
    'You may use read_file on workspace files only if strictly necessary; do NOT run shell commands (run_command), do NOT modify files, and do NOT take over the main task.',
    ...(historyText ? ['<session_context>', historyText, '</session_context>'] : []),
    ...(liveProgress ? ['<live_run_progress>', liveProgress, '</live_run_progress>'] : []),
    '<side_question>', question, '</side_question>',
  ].join('\n\n')
  const res = await runSide(deps, ctx, { prompt, cwd: workspaceRoot, preferBtw: true, effort: (deps.cfg().btwEffort ?? '').trim() || 'medium' })
  return res.ok ? ok(`**Side Answer (\`/agy btw\`)**\n\n${res.text}`) : err(`Side question failed: ${res.error ?? 'unknown error'}`)
}

export async function handleFork(deps: CommandDeps, ctx: CommandContext): Promise<CommandResult> {
  const rest = extractAfterSub(ctx, 'fork'), { sessionId, workspaceRoot, historyText } = resolveSessionContext(deps, ctx)
  const forksFile = deps.forksFile ?? join(stateDir(), 'session-forks.json'), forksKey = sessionId ?? 'global'
  if (/^list$/i.test(rest)) {
    const list = readForkStore(forksFile)[forksKey] ?? []
    if (!list.length) return ok('No fork checkpoints saved for this session.')
    return ok([`**Session Fork Checkpoints** (${list.length})`, ...list.map((cp) => `- \`${cp.id}\` → conv \`${cp.conversationId}\` (${cp.model || 'default'})${cp.label ? ` · ${cp.label}` : ''} · ${new Date(cp.createdAt).toLocaleString()}`), 'Restore with `/agy fork restore <id>`.'].join('\n'))
  }
  const restoreMatch = rest.match(/^restore\s+(\S+)$/i)
  if (restoreMatch) {
    const id = restoreMatch[1]!, cp = (readForkStore(forksFile)[forksKey] ?? []).find((x) => x.id === id)
    if (!cp) return err(`Fork checkpoint \`${id}\` not found. Run \`/agy fork list\` to see saved forks.`)
    if (sessionId) dropBindings(deps, sessionId)
    deps.store().set(cp.bindingKey || sessionId || 'global', {
      conversationId: cp.conversationId, lastMessageCount: cp.lastMessageCount ?? 0, updatedAt: Date.now(),
      ...(cp.model ? { model: cp.model } : {}), ...(cp.sentImageIds?.length ? { sentImageIds: [...cp.sentImageIds] } : {}),
    })
    return ok(`Restored fork \`${cp.id}\` → agy conversation \`${cp.conversationId}\`.`)
  }
  const latest = findBindings(deps, sessionId)[0]
  let baseCp: ForkCheckpoint | null = null
  if (latest) {
    baseCp = {
      id: `fork-${randomUUID().slice(0, 8)}`, conversationId: latest[1].conversationId, bindingKey: latest[0],
      ...(latest[1].model ? { model: latest[1].model } : {}), lastMessageCount: latest[1].lastMessageCount,
      ...(latest[1].sentImageIds?.length ? { sentImageIds: [...latest[1].sentImageIds] } : {}),
      label: rest ? `before: ${rest.slice(0, 50)}` : 'checkpoint', createdAt: Date.now(),
    }
    saveForkCheckpoint(forksFile, forksKey, baseCp)
  }
  if (!rest) {
    dropBindings(deps, sessionId)
    return ok(baseCp ? `Saved checkpoint \`${baseCp.id}\` (agy conversation \`${baseCp.conversationId}\`) and reset the active binding for a new branch.\nRun \`/agy fork restore ${baseCp.id}\` at any time to return.` : 'No existing agy binding to snapshot; the next turn will start a fresh conversation branch.')
  }
  if (!deps.runOnce) return err('One-shot agy runner is not configured in this host.')
  const prompt = ['This is a forked exploration branch of the current session.', ...(historyText ? ['<session_context>', historyText, '</session_context>'] : []), '<fork_prompt>', rest, '</fork_prompt>'].join('\n\n')
  const explicitModel = deps.cfg().defaultModel.trim()
  const res = await deps.runOnce({ prompt, mode: deps.cfg().permissionMode, cwd: workspaceRoot, ...(explicitModel ? { model: explicitModel } : {}), ...(ctx.invocation?.signal ? { signal: ctx.invocation.signal } : {}) })
  if (!res.ok) return err(`Fork execution failed: ${res.error ?? 'unknown error'}`)
  const lines = ['**Forked Branch Result**', '', res.text]
  if (res.conversationId) {
    const forkCp: ForkCheckpoint = { id: `fork-${randomUUID().slice(0, 8)}`, conversationId: res.conversationId, bindingKey: sessionId && res.accountId ? `${sessionId}:${res.accountId}` : (latest?.[0] ?? sessionId ?? 'global'), ...(explicitModel ? { model: explicitModel } : {}), label: rest.slice(0, 60), createdAt: Date.now() }
    saveForkCheckpoint(forksFile, forksKey, forkCp)
    lines.push('', `- **Branch Checkpoint**: \`${forkCp.id}\` (conv \`${res.conversationId}\`) — switch main session to it with \`/agy fork restore ${forkCp.id}\``)
  }
  if (baseCp) lines.push(`- **Prior Main Checkpoint**: \`${baseCp.id}\` (restore anytime with \`/agy fork restore ${baseCp.id}\`)`)
  return ok(lines.join('\n'))
}

async function handleGrill(deps: CommandDeps, ctx: CommandContext): Promise<CommandResult> {
  if (!deps.runOnce) return err('One-shot agy runner is not configured in this host.')
  const topic = extractAfterSub(ctx, ctx.sub), { workspaceRoot, historyText } = resolveSessionContext(deps, ctx)
  const prompt = [
    'Act as a rigorous engineering interviewer (`/grill-me`). Analyze the context and topic below, then ask 3–5 concrete design-alignment questions.',
    'For each question, provide numbered options, your recommended choice with trade-offs, and keep the questions focused on resolving real ambiguities.',
    'Answer directly from the context without calling any tools or modifying files.',
    ...(topic ? [`<focus_topic>\n${topic}\n</focus_topic>`] : []),
    ...(historyText ? ['<session_context>', historyText, '</session_context>'] : []),
  ].join('\n\n')
  const res = await runSide(deps, ctx, { prompt, cwd: workspaceRoot, effort: 'medium' })
  return res.ok ? ok(`**Design Alignment (\`/agy grill-me\`)**\n\n${res.text}`) : err(`Grill interview failed: ${res.error ?? 'unknown error'}`)
}

export async function handleLearn(deps: CommandDeps, ctx: CommandContext): Promise<CommandResult> {
  if (!deps.runOnce) return err('One-shot agy runner is not configured in this host.')
  const rawRest = extractAfterSub(ctx, 'learn'), apply = /(?:^|\s)--apply(?:\s|$)/i.test(rawRest)
  const focus = rawRest.replace(/(?:^|\s)--apply(?=\s|$)/gi, ' ').trim()
  const { workspaceRoot, historyText } = resolveSessionContext(deps, ctx)
  if (!historyText && !focus) return err('Provide a topic or run inside a session with conversation history: `/agy learn [--apply] [focus]`')
  const ctxBlocks = [...(focus ? [`<focus>\n${focus}\n</focus>`] : []), ...(historyText ? ['<session_context>', historyText, '</session_context>'] : [])]
  if (!apply) {
    const prompt = [
      'Distill the reusable workflow, pitfall, or convention from this session into a concise Antigravity Skill (`SKILL.md` with YAML frontmatter `name` & `description`) or Rule (`AGENTS.md` snippet).',
      'Show the proposed file path under `.agents/skills/<name>/SKILL.md` or `.agents/rules/<name>.md` and its markdown content. Answer directly from the context without calling any tools or writing files.',
      ...ctxBlocks,
    ].join('\n\n')
    const res = await runSide(deps, ctx, { prompt, cwd: workspaceRoot, effort: 'medium' })
    return res.ok ? ok(`**Extracted Skill / Rule Draft (Preview)**\n\n${res.text}\n\nApply directly into \`.agents/\` with: \`/agy learn --apply${focus ? ' ' + focus : ''}\``) : err(`Learn preview failed: ${res.error ?? 'unknown error'}`)
  }
  const applyPrompt = [
    'Distill a reusable Antigravity Skill (`kind: "skill"`, formatted as full SKILL.md with `---` frontmatter `name` and `description`) or Rule (`kind: "rule"`, Markdown content).',
    'Do NOT call file or shell tools; return the structured JSON (via the finish tool if provided) matching the schema. Use lowercase hyphenated `name` (`^[a-z0-9][a-z0-9-]{0,63}$`).',
    ...ctxBlocks,
  ].join('\n\n')
  const res = await runSide(deps, ctx, { prompt: applyPrompt, cwd: workspaceRoot, effort: 'medium', schema: LEARN_SCHEMA })
  if (!res.ok) return err(`Learn --apply failed: ${res.error ?? 'unknown error'}`)
  const p = parseJsonPayload(res.text), kind = p?.kind
  const name = typeof p?.name === 'string' ? p.name.trim() : '', summary = typeof p?.summary === 'string' ? p.summary.trim() : '', content = typeof p?.content === 'string' ? p.content : ''
  if ((kind !== 'skill' && kind !== 'rule') || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(name) || !content.trim()) return err(`Invalid structured output from agy --json-schema: ${res.text.slice(0, 300)}`)
  const agentsRoot = resolve(workspaceRoot, '.agents'), targetPath = kind === 'skill' ? resolve(agentsRoot, 'skills', name, 'SKILL.md') : resolve(agentsRoot, 'rules', `${name}.md`)
  if (!targetPath.startsWith(agentsRoot + sep)) return err('Refused to write learned customization outside `.agents/`.')
  mkdirSync(dirname(targetPath), { recursive: true })
  writeFileAtomicSync(targetPath, content)
  return ok(`Saved **${kind}** \`${name}\` to \`${targetPath}\`${summary ? `\n\n- **Summary**: ${summary}` : ''}`)
}

export async function handleCompact(deps: CommandDeps, ctx: CommandContext): Promise<CommandResult> {
  if (!deps.runOnce) return err('One-shot agy runner is not configured in this host.')
  const focus = extractAfterSub(ctx, 'compact'), { sessionId, workspaceRoot, historyText } = resolveSessionContext(deps, ctx)
  if (!historyText) return err('No conversation history found in this session to compact.')
  const prompt = [
    'Summarize the session history below into a compact, high-signal `<compacted-summary>` block preserving key decisions, modified file paths, verification status, and open tasks.',
    'Do NOT execute any tools or modify files.',
    ...(focus ? [`<compact_focus>\n${focus}\n</compact_focus>`] : []),
    '<session_context>', historyText, '</session_context>',
  ].join('\n\n')
  const res = await runSide(deps, ctx, { prompt, cwd: workspaceRoot, effort: 'low' })
  if (!res.ok) return err(`Compaction failed: ${res.error ?? 'unknown error'}`)
  const dropped = dropBindings(deps, sessionId), summary = /<compacted-summary>/i.test(res.text) ? res.text : `<compacted-summary>\n${res.text}\n</compacted-summary>`
  return ok(`**Session Compacted** (dropped ${dropped} agy conversation binding(s); next turn starts with a clean context)\n\n${summary}`)
}

export async function handleSlashBridge(deps: CommandDeps, ctx: CommandContext): Promise<CommandResult> {
  if (ctx.sub === 'btw') return handleBtw(deps, ctx)
  if (ctx.sub === 'fork') return handleFork(deps, ctx)
  if (ctx.sub === 'grill' || ctx.sub === 'grill-me') return handleGrill(deps, ctx)
  if (ctx.sub === 'learn') return handleLearn(deps, ctx)
  if (ctx.sub === 'compact') return handleCompact(deps, ctx)
  return err(`Unknown slash bridge command \`${ctx.sub}\`.`)
}
