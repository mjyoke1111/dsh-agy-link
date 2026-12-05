import type { PermissionMode, PluginConfig } from '../../common/types.ts'

export const SUPPORTED_ASPECT_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9', '1:8', '8:1', '1:4', '4:1'] as const
export const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.gif'] as const

export type ImageFailureCode =
  | 'EMPTY_PROMPT' | 'BAD_PARAMS' | 'AGY_NOT_INSTALLED' | 'NO_ACCOUNT'
  | 'IMAGE_REGION_UNSUPPORTED' | 'IMAGE_TOOL_ERROR' | 'IMAGE_NOT_FOUND'
  | 'IMAGE_INVALID' | 'IMAGE_ASPECT_MISMATCH' | 'AGY_AUTH' | 'TIMEOUT' | 'ABORTED' | 'AGY_ERROR' | 'HOST_UNAVAILABLE'

export interface ImageRequest {
  prompt: string; name?: string; aspectRatio?: string; imagePaths?: readonly string[]; outPath?: string
  model?: string; effort?: string; timeoutMs?: number; permissionMode?: PermissionMode; maxBytes?: number; force?: boolean
}

export interface ImageResult {
  ok: boolean; path: string; sourcePath?: string; uri?: string; mime: string; width: number; height: number
  aspectRatio: string; bytes: number; name: string; prompt: string; model: string; effort: string
  durationMs: number; attempts: number; conversationId?: string; accountId?: string; error?: string; code?: ImageFailureCode
}

export interface ImageTarget { model: string; effort: string }
export interface ImageCatalogLike { source?: string; models: ReadonlyArray<{ id: string }> }
export interface ImageAgentCall {
  prompt: string; model: string; effort: string; permissionMode: PermissionMode; timeoutMs: number
  imagePaths: readonly string[]; quotaModel?: string; excludeAccountIds?: readonly string[]; signal?: AbortSignal
}
export interface ImageAgentToolCall { name: string; args?: unknown; output?: string; error?: string }
export interface ImageAgentResult {
  ok: boolean; text: string; conversationId?: string; toolCalls: ImageAgentToolCall[]
  subagents: Array<{ conversationId?: string; logUri?: string }>; home?: string
  error?: string; code?: string; accountId?: string; durationMs: number
}

export interface ImageServiceDeps {
  cfg: () => PluginConfig; bin: () => string | null; run: (call: ImageAgentCall) => Promise<ImageAgentResult>
  catalog?: () => ImageCatalogLike; poolQuotaHops?: () => number
  onQuotaExhausted?: (accountId: string | undefined, model: string, errorText: string, quotaModel?: string) => boolean
  imageQuotaModel?: () => string; onModelSuccess?: (accountId: string, quotaModel: string) => void
  log?: (msg: string) => void; now?: () => number
}

export interface ImageInfo { mime: string; ext: string; width: number; height: number }
