import { readFileSync, realpathSync } from 'node:fs'
import { join, resolve as resolvePath } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolveConfig, stateDir } from '../common/config.ts'
import type { PermissionMode } from '../common/types.ts'
import { AgyAdapter } from '../host/adapter.ts'
import {
  ImageService, buildImageAgentPrompt, imageSummary, normalizeImageName, runViaAdapter,
  type AdapterLike, type ImageRequest, type ImageResult,
} from '../host/image.ts'
import { ModelCatalog } from '../host/models.ts'
import { AccountPoolManager } from '../host/pool.ts'
import { RunRegistry } from '../host/run-registry.ts'
import { SessionStore } from '../host/sessions.ts'
import { createPoolQuotaHooks } from '../provider/quota-failover.ts'
import { resolveAgyBin } from '../runtime/agy/bin.ts'

const USAGE = `dsh-agy-image — Generate images via agy's generate_image tool (headless)

Usage: dsh-agy-image -p "<prompt>" [options]

Options:
  -p, --prompt <text>       Image prompt (required)
  -n, --name <stem>         Output filename stem · -a, --aspect-ratio <w:h> · -o, --out <path>
  -i, --image, --ref <path> Reference image path (repeatable)
  --model <id> · --effort <lvl> · --timeout <sec> · --permission-mode <m> · --max-bytes <n>
  --json · --force · --dry-run · -q, --quiet · -h, --help · -V, --version

Exit codes: 0 ok · 2 bad args · 3 agy not found · 4 failed · 5 invalid artifact · 6 account/region unavailable
`

export interface ImageCliArgs {
  prompt?: string; name?: string; aspectRatio?: string; imagePaths: string[]; outPath?: string
  model?: string; effort?: string; timeoutSeconds?: number; permissionMode?: PermissionMode; maxBytes?: number
  json: boolean; force: boolean; dryRun: boolean; quiet: boolean; help: boolean; version: boolean
}
export interface ImageCliStreams { stdout: (text: string) => void; stderr: (text: string) => void }
export interface ImageServiceLike { generate(req: ImageRequest): Promise<ImageResult> }
export interface ImageCliIo extends ImageCliStreams { createService: (args: ImageCliArgs, req: ImageRequest) => ImageServiceLike }
export { runViaAdapter, type AdapterLike }

const MODES = new Set<string>(['skip', 'auto', 'plan', 'accept-edits'])
const STR_FLAGS: Record<string, 'prompt' | 'name' | 'aspectRatio' | 'outPath' | 'model' | 'effort'> = {
  '-p': 'prompt', '--prompt': 'prompt', '-n': 'name', '--name': 'name',
  '-a': 'aspectRatio', '--aspect-ratio': 'aspectRatio', '--ratio': 'aspectRatio',
  '-o': 'outPath', '--out': 'outPath', '--output': 'outPath', '--model': 'model', '--effort': 'effort',
}
const BOOL_FLAGS: Record<string, 'json' | 'force' | 'dryRun' | 'quiet' | 'help' | 'version'> = {
  '--json': 'json', '--force': 'force', '--dry-run': 'dryRun', '--quiet': 'quiet', '-q': 'quiet',
  '-h': 'help', '--help': 'help', '-V': 'version', '--version': 'version',
}
const EXIT_CODES: Record<string, number> = {
  BAD_PARAMS: 2, EMPTY_PROMPT: 2, AGY_NOT_INSTALLED: 3,
  IMAGE_INVALID: 5, IMAGE_NOT_FOUND: 5, IMAGE_ASPECT_MISMATCH: 5,
  NO_ACCOUNT: 6, IMAGE_REGION_UNSUPPORTED: 6, AGY_AUTH: 6,
}

export function parseImageCliArgs(argv: readonly string[]): ImageCliArgs {
  const out: ImageCliArgs = { imagePaths: [], json: false, force: false, dryRun: false, quiet: false, help: false, version: false }
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]!
    const next = (): string | undefined => { const v = argv[++i]; return v === undefined || v.startsWith('-') ? undefined : v }
    if (tok in STR_FLAGS) { out[STR_FLAGS[tok]!] = next(); continue }
    if (tok in BOOL_FLAGS) { out[BOOL_FLAGS[tok]!] = true; continue }
    if (tok === '-i' || tok === '--image' || tok === '--ref' || tok === '--reference') {
      const v = next(); if (v !== undefined) out.imagePaths.push(v)
    } else if (tok === '--timeout' || tok === '--max-bytes') {
      const v = Number(next())
      if (Number.isFinite(v) && v > 0) { if (tok === '--timeout') out.timeoutSeconds = v; else out.maxBytes = v }
    } else if (tok === '--permission-mode') {
      const v = next(); if (v !== undefined && MODES.has(v)) out.permissionMode = v as PermissionMode
    } else throw new Error('unknown argument: ' + tok)
  }
  return out
}

const toRequest = (a: ImageCliArgs): ImageRequest => ({
  prompt: a.prompt ?? '',
  ...(a.name !== undefined && { name: a.name }),
  ...(a.aspectRatio !== undefined && { aspectRatio: a.aspectRatio }),
  ...(a.imagePaths.length > 0 && { imagePaths: a.imagePaths }),
  ...(a.outPath !== undefined && { outPath: a.outPath }),
  ...(a.model !== undefined && { model: a.model }),
  ...(a.effort !== undefined && { effort: a.effort }),
  ...(a.timeoutSeconds !== undefined && { timeoutMs: Math.round(a.timeoutSeconds * 1000) }),
  ...(a.permissionMode !== undefined && { permissionMode: a.permissionMode }),
  ...(a.maxBytes !== undefined && { maxBytes: a.maxBytes }),
  ...(a.force && { force: true }),
})

export function packageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: unknown }
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0'
  } catch { return '0.0.0' }
}

export const jsonOf = (res: ImageResult): string => JSON.stringify(res)
const exitCodeFor = (res: ImageResult): number => res.code === undefined ? (res.ok ? 0 : 4) : (EXIT_CODES[res.code] ?? 4)
const createImageCatalog = (cfg: ReturnType<typeof resolveConfig>): ModelCatalog =>
  new ModelCatalog(async () => { throw new Error('model discovery is disabled for the image CLI') }, cfg.fallbackModels, 300_000, undefined, { cacheFile: join(stateDir(), 'model-catalog.json') })

export function createImageAdapter(
  cfg: ReturnType<typeof resolveConfig>, log?: (m: string) => void,
  catalog: ModelCatalog = createImageCatalog(cfg), pool: AccountPoolManager = new AccountPoolManager(),
): AgyAdapter {
  return new AgyAdapter({
    getConfig: () => cfg, catalog, store: new SessionStore(join(stateDir(), 'cli-image-sessions.json')), pool,
    bin: () => resolveAgyBin(cfg), acquire: () => Promise.resolve(() => undefined), runs: new RunRegistry(), log: (m) => log?.(m),
  })
}

export function createDefaultImageService(args: ImageCliArgs, _req: ImageRequest, writeErr: (text: string) => void): ImageServiceLike {
  const cfg = resolveConfig(undefined)
  if (cfg.workspaceRoot === '') cfg.workspaceRoot = process.cwd()
  const bin = resolveAgyBin(cfg), catalog = createImageCatalog(cfg), pool = new AccountPoolManager()
  const adapter = createImageAdapter(cfg, args.quiet ? undefined : (m) => writeErr('[agy] ' + m + '\n'), catalog, pool)
  return new ImageService({
    cfg: () => cfg, bin: () => bin, run: (call) => runViaAdapter(adapter, call), catalog: () => catalog.get(),
    ...createPoolQuotaHooks(pool), ...(args.quiet ? {} : { log: (m) => writeErr('[image] ' + m + '\n') }),
  })
}

export async function runImageCli(argv: readonly string[], io: Partial<ImageCliIo> = {}): Promise<number> {
  const write = io.stdout ?? ((t: string) => { process.stdout.write(t) })
  const writeErr = io.stderr ?? ((t: string) => { process.stderr.write(t) })
  let args: ImageCliArgs
  try { args = parseImageCliArgs(argv) } catch (e) { writeErr((e instanceof Error ? e.message : String(e)) + '\n\n' + USAGE); return 2 }
  if (args.help) { write(USAGE); return 0 }
  if (args.version) { write(packageVersion() + '\n'); return 0 }
  if (!args.prompt?.trim()) { writeErr('missing --prompt\n\n' + USAGE); return 2 }
  const req = toRequest(args)
  if (args.dryRun) {
    const refs = args.imagePaths.map((p) => resolvePath(p))
    write(buildImageAgentPrompt({
      prompt: args.prompt, name: normalizeImageName(args.name, Date.now()),
      ...(args.aspectRatio !== undefined && { aspectRatio: args.aspectRatio }), ...(refs.length > 0 && { imagePaths: refs }),
    }) + '\n')
    return 0
  }
  const service = io.createService ? io.createService(args, req) : createDefaultImageService(args, req, writeErr)
  let res: ImageResult
  try { res = await service.generate(req) } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (args.json) write(JSON.stringify({ ok: false, code: 'AGY_ERROR', error: msg, prompt: req.prompt }) + '\n')
    else writeErr('image generation failed: ' + msg + '\n')
    return 4
  }
  if (args.json) write(jsonOf(res) + '\n')
  else if (res.ok) { write(res.path + '\n'); if (!args.quiet) writeErr(imageSummary(res).split('\n').slice(1).join('\n') + '\n') }
  else { writeErr('image generation failed: ' + (res.error ?? 'unknown error') + '\n'); if (res.code !== undefined) writeErr('code: ' + res.code + '\n') }
  return exitCodeFor(res)
}

const isCliEntry = (): boolean => {
  const entry = process.argv[1]
  if (!entry) return false
  try { return import.meta.url === pathToFileURL(realpathSync(entry)).href } catch { return false }
}

if (isCliEntry()) {
  runImageCli(process.argv.slice(2)).then((code) => { process.exitCode = code })
    .catch((e) => { process.stderr.write((e instanceof Error ? e.stack ?? e.message : String(e)) + '\n'); process.exitCode = 1 })
}
