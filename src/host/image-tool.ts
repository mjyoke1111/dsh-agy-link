// agy_image — in-session DSH tool for Antigravity image generation/editing via ImageService.
import { pathToFileURL } from 'node:url'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { SUPPORTED_ASPECT_RATIOS, type ImageRequest, type ImageResult, type ImageService } from './image.ts'

const REF_SPLIT_RE = /[\n,]+/

export function formatImageResultMarkdown(res: ImageResult): string {
  const metaParts = [
    `${res.width}×${res.height}`, res.aspectRatio, res.mime,
    res.bytes >= 1024 * 1024 ? `${(res.bytes / (1024 * 1024)).toFixed(2)} MB` : `${Math.round(res.bytes / 1024)} KB`,
    `${(res.durationMs / 1000).toFixed(1)}s`, res.model,
    ...(res.accountId ? [`account: ${res.accountId}`] : []),
  ]
  return `![${res.name || 'agy-image'}](${pathToFileURL(res.path).href})\n\n- **Path**: \`${res.path}\`\n- **Info**: ${metaParts.join(' · ')}`
}

const optStr = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined)

export function defineAgyImageTool(deps: { imageService: () => ImageService; log?: (msg: string) => void }) {
  return defineTool({
    name: 'agy_image',
    description: 'Generate or edit an image using Google Antigravity built-in image generation (`generate_image`), reusing the agy account pool and region/quota failover. Returns markdown with the verified local image path.',
    parameters: {
      prompt: { type: 'string', required: true, description: 'Detailed image prompt (or edit instruction when imagePaths is given).' },
      name: { type: 'string', description: 'Optional filename stem for the generated artifact.' },
      aspectRatio: { type: 'string', description: `Optional aspect ratio (${SUPPORTED_ASPECT_RATIOS.join(', ')}).` },
      imagePaths: { type: 'string', description: 'Optional comma- or newline-separated local reference/source image paths for editing.' },
      outPath: { type: 'string', description: 'Optional output file path or directory to copy the generated image into.' },
      model: { type: 'string', description: 'Optional driving Antigravity model id.' },
      effort: { type: 'string', description: 'Optional reasoning effort (e.g. low, medium, high).' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    timeoutMs: 5 * 60_000,
    async execute(args, exec) {
      const refRaw = optStr(args.imagePaths)
      const refList = refRaw ? refRaw.split(REF_SPLIT_RE).map((s) => s.trim()).filter(Boolean) : []
      const name = optStr(args.name), aspectRatio = optStr(args.aspectRatio), outPath = optStr(args.outPath), model = optStr(args.model), effort = optStr(args.effort)
      const req: ImageRequest = {
        prompt: String(args.prompt ?? ''),
        ...(name ? { name } : {}), ...(aspectRatio ? { aspectRatio } : {}), ...(refList.length ? { imagePaths: refList } : {}),
        ...(outPath ? { outPath } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}),
      }
      deps.log?.(`agy_image tool invoked: ratio=${req.aspectRatio ?? 'auto'} refs=${refList.length}`)
      const res = await deps.imageService().generate(req, exec.signal)
      if (!res.ok) throw new Error(`agy_image failed (${res.code ?? 'AGY_ERROR'}): ${res.error ?? 'unknown error'}`)
      return formatImageResultMarkdown(res)
    },
  })
}
