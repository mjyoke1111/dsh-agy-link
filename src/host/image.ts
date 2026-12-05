// Stable façade re-exporting agy image generation from src/features/image/index.ts.
export {
  IMAGE_EXTENSIONS, ImageService, SUPPORTED_ASPECT_RATIOS, aspectMatches, buildImageAgentPrompt,
  emptyImageResult, extractImagePaths, imageSummary, normalizeAspectRatio, normalizeImageName,
  parseImageReply, readImageInfo, resolveImageTarget, runViaAdapter, simplifyRatio, sniffImage,
} from '../features/image/index.ts'
export type {
  AdapterLike, ImageAgentCall, ImageAgentResult, ImageAgentToolCall, ImageCatalogLike,
  ImageFailureCode, ImageInfo, ImageRequest, ImageResult, ImageServiceDeps, ImageTarget,
} from '../features/image/index.ts'
