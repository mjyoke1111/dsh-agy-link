// `dsh-agy-image` — generate an image through agy's built-in `generate_image`
// tool without an interactive DSH session (headless-friendly). Spec:
// .spec/image.md.
//
// Architecture: this CLI does NOT spawn agy on its own. It instantiates the
// plugin's real `AgyAdapter` with `purpose:'image'`, which is the same route a
// normal turn uses — account pool selection, quota cooldown/rotation, proxy,
// failure classification, model/effort resolution and the retry-on-effort
// refusal all come from that one implementation. The adapter hands raw agy
// events back through `agyOnEvent`; the shared `ImageService` turns them into a
// validated artifact.
import { readFileSync, realpathSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolveConfig, stateDir } from '../common/config.ts'
import { type PermissionMode } from '../common/types.ts'
import {
  ImageService,
  buildImageAgentPrompt,
  imageSummary,
  normalizeImageName,
  runViaAdapter,
  type AdapterLike,
  type ImageRequest,
  type ImageResult,
} from '../host/image.ts'
import { AgyAdapter } from '../host/adapter.ts'
import { ModelCatalog } from '../host/models.ts'
import { AccountPoolManager } from '../host/pool.ts'
import { RunRegistry } from '../host/run-registry.ts'
import { SessionStore } from '../host/sessions.ts'
import { resolveAgyBin } from '../host/runner.ts'
import { createPoolQuotaHooks } from '../provider/quota-failover.ts'

const USAGE = `dsh-agy-image — Generate images via agy's built-in generate_image tool (headless, no interactive session)

Usage:
  dsh-agy-image -p "<prompt>" [options]

Required:
  -p, --prompt <text>        Image prompt (passed verbatim to generate_image.Prompt)

Options:
  -n, --name <stem>          Output filename stem (default: agy-image-<timestamp>)
  -a, --aspect-ratio <w:h>   1:1 | 2:3 | 3:2 | 3:4 | 4:3 | 4:5 | 5:4 | 9:16 | 16:9 | 21:9 | 1:8 | 8:1 | 1:4 | 4:1
  -i, --image, --ref <path>  Reference/source image path (repeatable; for image editing)
  -o, --out <path>           Copy the generated image to this file path or directory
      --model <id>           Model used to invoke the tool (defaults to plugin config)
      --effort <level>       Reasoning effort level (default: medium)
      --timeout <seconds>    End-to-end generation timeout in seconds (default: 240)
      --permission-mode <m>  skip | auto | plan | accept-edits (defaults to plugin config)
      --max-bytes <n>        Maximum accepted artifact size in bytes (default: 20MiB)
      --json                 Print structured JSON (ok/path/width/height/mime/...)
      --force                Bypass the in-process result cache and regenerate
      --dry-run              Print the bridge prompt that would be sent to agy and exit
      --quiet                Suppress auxiliary stderr output
  -h, --help                 Show this help
  -V, --version              Show version

Examples:
  dsh-agy-image -p "A Shiba Inu wearing sunglasses, flat illustration" -a 16:9 -o ./dog.jpg
  dsh-agy-image -p "Change the background to night" -i ./day.png -n night_scene --json

Account pool: shares ~/.dsh/agy-accounts/pool.json with the main DSH flow.
Quota exhaustion and regional rejections automatically rotate accounts on retry.

Exit codes:
  0 success · 2 bad arguments · 3 agy not found · 4 generation failed
  5 artifact validation failed · 6 account/region unavailable
`

export interface ImageCliArgs {
  prompt?: string
  name?: string
  aspectRatio?: string
  imagePaths: string[]
  outPath?: string
  model?: string
  effort?: string
  timeoutSeconds?: number
  permissionMode?: PermissionMode
  maxBytes?: number
  json: boolean
  force: boolean
  dryRun: boolean
  quiet: boolean
  help: boolean
  version: boolean
}

const MODES: readonly PermissionMode[] = ['skip', 'auto', 'plan', 'accept-edits']

/** Parse argv (without node/script). Unknown flags are a usage error. */
export function parseImageCliArgs(argv: readonly string[]): ImageCliArgs {
  const out: ImageCliArgs = { imagePaths: [], json: false, force: false, dryRun: false, quiet: false, help: false, version: false }
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]!
    const next = (): string | undefined => {
      const v = argv[++i]
      return v === undefined || v.startsWith('-') ? undefined : v
    }
    switch (tok) {
      case '-p':
      case '--prompt':
        out.prompt = next()
        break
      case '-n':
      case '--name':
        out.name = next()
        break
      case '-a':
      case '--aspect-ratio':
      case '--ratio':
        out.aspectRatio = next()
        break
      case '-i':
      case '--image':
      case '--ref':
      case '--reference': {
        const v = next()
        if (v !== undefined) out.imagePaths.push(v)
        break
      }
      case '-o':
      case '--out':
      case '--output':
        out.outPath = next()
        break
      case '--model':
        out.model = next()
        break
      case '--effort':
        out.effort = next()
        break
      case '--timeout': {
        const v = Number(next())
        if (Number.isFinite(v) && v > 0) out.timeoutSeconds = v
        break
      }
      case '--permission-mode': {
        const v = next()
        if (v !== undefined && (MODES as readonly string[]).includes(v)) out.permissionMode = v as PermissionMode
        break
      }
      case '--max-bytes': {
        const v = Number(next())
        if (Number.isFinite(v) && v > 0) out.maxBytes = v
        break
      }
      case '--json':
        out.json = true
        break
      case '--force':
        out.force = true
        break
      case '--dry-run':
        out.dryRun = true
        break
      case '--quiet':
      case '-q':
        out.quiet = true
        break
      case '-h':
      case '--help':
        out.help = true
        break
      case '-V':
      case '--version':
        out.version = true
        break
      default:
        throw new Error('unknown argument: ' + tok)
    }
  }
  return out
}

function toRequest(args: ImageCliArgs): ImageRequest {
  return {
    prompt: args.prompt ?? '',
    ...(args.name === undefined ? {} : { name: args.name }),
    ...(args.aspectRatio === undefined ? {} : { aspectRatio: args.aspectRatio }),
    ...(args.imagePaths.length === 0 ? {} : { imagePaths: args.imagePaths }),
    ...(args.outPath === undefined ? {} : { outPath: args.outPath }),
    ...(args.model === undefined ? {} : { model: args.model }),
    ...(args.effort === undefined ? {} : { effort: args.effort }),
    ...(args.timeoutSeconds === undefined ? {} : { timeoutMs: Math.round(args.timeoutSeconds * 1000) }),
    ...(args.permissionMode === undefined ? {} : { permissionMode: args.permissionMode }),
    ...(args.maxBytes === undefined ? {} : { maxBytes: args.maxBytes }),
    ...(args.force ? { force: true } : {}),
  }
}

export function packageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: unknown }
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

/** One JSON line the CLI always prints, so scripts never parse prose. */
export function jsonOf(res: ImageResult): string {
  return JSON.stringify(res)
}

function exitCodeFor(res: ImageResult): number {
  switch (res.code) {
    case undefined:
      return res.ok ? 0 : 4
    case 'BAD_PARAMS':
    case 'EMPTY_PROMPT':
      return 2
    case 'AGY_NOT_INSTALLED':
      return 3
    case 'IMAGE_INVALID':
    case 'IMAGE_NOT_FOUND':
    case 'IMAGE_ASPECT_MISMATCH':
      return 5
    case 'NO_ACCOUNT':
    case 'IMAGE_REGION_UNSUPPORTED':
    case 'AGY_AUTH':
      return 6
    default:
      return 4
  }
}

export { runViaAdapter, type AdapterLike }

/** Hydrate the cached catalog from disk without spawning `agy models`. */
function createImageCatalog(cfg: ReturnType<typeof resolveConfig>): ModelCatalog {
  return new ModelCatalog(
    async () => {
      throw new Error('model discovery is disabled for the image CLI')
    },
    cfg.fallbackModels,
    300_000,
    undefined,
    { cacheFile: join(stateDir(), 'model-catalog.json') },
  )
}

/** Build the real adapter (same deps as the smoke scripts / host). */
export function createImageAdapter(
  cfg: ReturnType<typeof resolveConfig>,
  log?: (m: string) => void,
  catalog: ModelCatalog = createImageCatalog(cfg),
  pool: AccountPoolManager = new AccountPoolManager(),
): AgyAdapter {
  return new AgyAdapter({
    getConfig: () => cfg,
    // Image generation never needs the model picker; hydrating the disk cache
    // avoids spawning `agy models` while still letting auto mode spot Hydrogen.
    catalog,
    store: new SessionStore(join(stateDir(), 'cli-image-sessions.json')),
    pool,
    bin: () => resolveAgyBin(cfg),
    acquire: () => Promise.resolve(() => undefined),
    runs: new RunRegistry(),
    log: (m: string) => log?.(m),
  })
}

export interface ImageCliStreams {
  /** Write to standard output (defaults to process.stdout). */
  stdout: (text: string) => void
  /** Write to standard error (defaults to process.stderr). */
  stderr: (text: string) => void
}

/** Minimal generation-service surface the CLI drives. */
export interface ImageServiceLike {
  generate(req: ImageRequest): Promise<ImageResult>
}

/**
 * Test seam: everything the CLI touches outside its own logic. The default path
 * (no io passed) is byte-for-byte the previous behaviour — process.stdout /
 * process.stderr and the real adapter-backed ImageService.
 */
export interface ImageCliIo extends ImageCliStreams {
  /** Build the generation service; defaults to the real adapter-backed service. */
  createService: (args: ImageCliArgs, req: ImageRequest) => ImageServiceLike
}

/** Build the real adapter-backed service (same deps as the smoke scripts / host). */
export function createDefaultImageService(
  args: ImageCliArgs,
  _req: ImageRequest,
  writeErr: (text: string) => void,
): ImageServiceLike {
  const cfg = resolveConfig(undefined)
  // No DSH session backs the CLI: pin the workspace so the adapter does not
  // warn about an unresolved session cwd and agy runs somewhere predictable.
  if (cfg.workspaceRoot === '') cfg.workspaceRoot = process.cwd()
  const bin = resolveAgyBin(cfg)
  const catalog = createImageCatalog(cfg)
  const pool = new AccountPoolManager()
  const adapter = createImageAdapter(cfg, args.quiet ? undefined : (m) => writeErr('[agy] ' + m + '\n'), catalog, pool)
  const quotaHooks = createPoolQuotaHooks(pool)
  return new ImageService({
    cfg: () => cfg,
    bin: () => bin,
    run: (call) => runViaAdapter(adapter, call),
    catalog: () => catalog.get(),
    ...quotaHooks,
    ...(args.quiet ? {} : { log: (m: string) => writeErr('[image] ' + m + '\n') }),
  })
}

export async function runImageCli(argv: readonly string[], io: Partial<ImageCliIo> = {}): Promise<number> {
  const write = io.stdout ?? ((text: string) => { process.stdout.write(text) })
  const writeErr = io.stderr ?? ((text: string) => { process.stderr.write(text) })
  let args: ImageCliArgs
  try {
    args = parseImageCliArgs(argv)
  } catch (e) {
    writeErr(String(e instanceof Error ? e.message : e) + '\n\n' + USAGE)
    return 2
  }
  if (args.help) {
    write(USAGE)
    return 0
  }
  if (args.version) {
    write(packageVersion() + '\n')
    return 0
  }
  if (args.prompt === undefined || args.prompt.trim() === '') {
    writeErr('missing --prompt\n\n' + USAGE)
    return 2
  }
  const req = toRequest(args)
  if (args.dryRun) {
    const name = normalizeImageName(args.name, Date.now())
    const refs = (args.imagePaths ?? []).map((p) => resolvePath(p))
    write(
      buildImageAgentPrompt({
        prompt: args.prompt,
        name,
        ...(args.aspectRatio === undefined ? {} : { aspectRatio: args.aspectRatio }),
        ...(refs.length === 0 ? {} : { imagePaths: refs }),
      }) + '\n',
    )
    return 0
  }

  const service = io.createService !== undefined
    ? io.createService(args, req)
    : createDefaultImageService(args, req, writeErr)

  let res: ImageResult
  try {
    res = await service.generate(req)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (args.json) {
      write(JSON.stringify({ ok: false, code: 'AGY_ERROR', error: message, prompt: req.prompt }) + '\n')
    } else {
      writeErr('image generation failed: ' + message + '\n')
    }
    return 4
  }
  if (args.json) {
    write(jsonOf(res) + '\n')
  } else if (res.ok) {
    write(res.path + '\n')
    if (!args.quiet) {
      writeErr(imageSummary(res).split('\n').slice(1).join('\n') + '\n')
    }
  } else {
    writeErr('image generation failed: ' + (res.error ?? 'unknown error') + '\n')
    if (res.code !== undefined) writeErr('code: ' + res.code + '\n')
  }
  return exitCodeFor(res)
}

/** True when this module is the CLI entry (works through npm bin symlinks). */
function isCliEntry(): boolean {
  const entry = process.argv[1]
  if (entry === undefined || entry === '') return false
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href
  } catch {
    return false
  }
}

if (isCliEntry()) {
  runImageCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((e) => {
      process.stderr.write((e instanceof Error ? e.stack ?? e.message : String(e)) + '\n')
      process.exitCode = 1
    })
}
