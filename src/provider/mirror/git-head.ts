import { execFile, execFileSync } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const MAX_ROOT_CACHE = 128
const ROOT_CACHE_TTL_MS = 60_000
const RE_BSLASH = /\\/g
const gitRootCache = new Map<string, { root: string | null; at: number }>()

function getCachedRoot(dir: string): string | null | undefined {
  const hit = gitRootCache.get(dir)
  if (!hit) return undefined
  if (Date.now() - hit.at > ROOT_CACHE_TTL_MS) { gitRootCache.delete(dir); return undefined }
  return hit.root
}

function setCachedRoot(dir: string, root: string | null): void {
  if (gitRootCache.size >= MAX_ROOT_CACHE) {
    const oldest = gitRootCache.keys().next()
    if (!oldest.done) gitRootCache.delete(oldest.value)
  }
  gitRootCache.set(dir, { root, at: Date.now() })
}

const sanitizeContent = (content: unknown): string | null => {
  const s = typeof content === 'string' ? content : ''
  return s.includes('\u0000') ? null : s
}

export function getGitHeadContent(filePath: string, execFn = execFileSync): string | null {
  if (!filePath || typeof filePath !== 'string' || filePath === 'file') return null
  try {
    const resolved = path.resolve(filePath), dir = path.dirname(resolved)
    const useCache = execFn === execFileSync
    let root = useCache ? getCachedRoot(dir) : undefined
    if (root === undefined) {
      const top = execFn('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 500, windowsHide: true })
      root = typeof top === 'string' && top.trim() ? top.trim() : null
      if (useCache) setCachedRoot(dir, root)
    }
    if (!root) return null
    const relPath = path.relative(root, resolved).replace(RE_BSLASH, '/')
    if (relPath.startsWith('..')) return null
    return sanitizeContent(execFn('git', ['show', `HEAD:${relPath}`], { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 500, windowsHide: true }))
  } catch { return null }
}

export type AsyncExecFileFn = (
  file: string, args: readonly string[], options: { cwd: string; encoding: 'utf-8'; timeout: number; windowsHide: boolean },
) => Promise<{ stdout: string }>

export async function getGitHeadContentAsync(filePath: string, execFn: AsyncExecFileFn = execFileAsync as unknown as AsyncExecFileFn): Promise<string | null> {
  if (!filePath || typeof filePath !== 'string' || filePath === 'file') return null
  try {
    const resolved = path.resolve(filePath), dir = path.dirname(resolved)
    const useCache = execFn === (execFileAsync as unknown as AsyncExecFileFn)
    let root = useCache ? getCachedRoot(dir) : undefined
    if (root === undefined) {
      const res = await execFn('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf-8', timeout: 500, windowsHide: true })
      root = typeof res.stdout === 'string' && res.stdout.trim() ? res.stdout.trim() : null
      if (useCache) setCachedRoot(dir, root)
    }
    if (!root) return null
    const relPath = path.relative(root, resolved).replace(RE_BSLASH, '/')
    if (relPath.startsWith('..')) return null
    const contentRes = await execFn('git', ['show', `HEAD:${relPath}`], { cwd: root, encoding: 'utf-8', timeout: 500, windowsHide: true })
    return sanitizeContent(contentRes.stdout)
  } catch { return null }
}
