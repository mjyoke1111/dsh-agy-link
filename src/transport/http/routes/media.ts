import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { stateDir } from '../../../common/config.ts'
import { statSafe } from '../../../common/fast-io.ts'
import {
  handleAssetRequest, handleMediaRequestAsync, handleOpenFile,
  type HttpRequestLike, type HttpResponseLike,
} from '../../../host/media-route.ts'
import type { HostServices } from '../../../host/services.ts'
import { brainDirCandidates } from '../../../runtime/agy/db/paths.ts'
import { headerOf, type RawRes, type RouteRegistrar } from '../respond.ts'

let mermaidCache: { file: string; content: Buffer; etag: string } | null = null

function handleMermaid(services: HostServices, req: unknown, res: unknown): void {
  const { hostDir } = services
  const raw = res as RawRes
  const file = [
    join(hostDir, 'mermaid.min.js'),
    join(hostDir, 'assets', 'mermaid.min.js'),
    join(hostDir, '..', 'assets', 'mermaid.min.js'),
    join(hostDir, '..', '..', 'assets', 'mermaid.min.js'),
  ].find((c) => statSafe(c) !== null) ?? null
  if (!file) { raw.writeHead(404, { 'content-type': 'text/plain' }); raw.end('mermaid.min.js not found'); return }
  try {
    if (mermaidCache === null || mermaidCache.file !== file) {
      const content = readFileSync(file)
      mermaidCache = { file, content, etag: `"${createHash('sha1').update(content).digest('base64url').slice(0, 16)}"` }
    }
    const inm = headerOf(req, 'if-none-match')
    if (inm !== '' && inm.split(',').some((t) => t.trim() === mermaidCache!.etag || t.trim() === '*')) {
      raw.writeHead(304, { etag: mermaidCache.etag, 'cache-control': 'public, max-age=86400' }); raw.end(); return
    }
    raw.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'public, max-age=86400', etag: mermaidCache.etag })
    raw.end(mermaidCache.content)
  } catch (err) {
    raw.writeHead(500, { 'content-type': 'text/plain' }); raw.end('read error: ' + String(err))
  }
}

export function collectWorkspaceRoots(
  services: HostServices,
  opts: { includeDownloadsAndTmp?: boolean; includePersistedCwds?: boolean } = {},
): string[] {
  const { getConfig, mediaDir, activeCwds, store } = services
  const roots = new Set<string>()
  const add = (p: string | undefined, checkExists = false): void => {
    if (p && !roots.has(p) && (!checkExists || statSafe(p) !== null)) roots.add(p)
  }
  add(getConfig().workspaceRoot)
  if (typeof mediaDir === 'function') add(mediaDir())
  if (typeof activeCwds === 'function') for (const c of activeCwds()) add(c)
  if (opts.includePersistedCwds !== false && typeof store?.all === 'function') {
    try { for (const b of Object.values(store.all())) if (typeof b?.cwd === 'string') add(b.cwd, true) } catch {}
  }
  add(process.cwd())
  const includeExtra = opts.includeDownloadsAndTmp !== false
  const home = homedir()
  for (const name of includeExtra ? ['Developer', 'Workspace', 'Projects', 'Desktop', 'Downloads'] : ['Developer', 'Workspace', 'Projects', 'Desktop']) {
    add(join(home, name), true)
  }
  if (includeExtra) add(tmpdir(), true)
  try { for (const b of brainDirCandidates()) add(b, true) } catch {}
  return [...roots]
}

export function register(reg: RouteRegistrar, services: HostServices): void {
  const assetDir = ['assets', '../assets', '../../assets'].map((p) => join(services.hostDir, p)).find((c) => statSafe(c) !== null) ?? join(services.hostDir, 'assets')
  reg({ kind: 'exact', path: '/plugins/agy-link/mermaid.min.js', handler: (req, res) => handleMermaid(services, req, res) })
  reg({ kind: 'exact', path: '/plugins/agy-link/media', handler: (req, res) => {
    const conn = services.connection?.()
    void handleMediaRequestAsync(req as HttpRequestLike, res as HttpResponseLike, {
      workspaceRoots: collectWorkspaceRoots(services), cacheDir: join(stateDir(), 'media-cache'), ...(conn ? { connection: conn } : {}),
    })
  } })
  reg({ kind: 'exact', path: '/plugins/agy-link/open', handler: (req, res) => {
    const conn = services.connection?.()
    handleOpenFile(req as HttpRequestLike, res as HttpResponseLike, {
      workspaceRoots: collectWorkspaceRoots(services, { includeDownloadsAndTmp: false, includePersistedCwds: false }),
      ...(conn ? { connection: conn } : {}),
    })
  } })
  reg({ kind: 'prefix', path: '/plugins/agy-link/assets', handler: (req, res) => handleAssetRequest(req as HttpRequestLike, res as HttpResponseLike, assetDir) })
}
