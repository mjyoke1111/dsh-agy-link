// /agy doctor diagnostic report writer with secret/token redaction and 0600 permissions.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { findDuplicateEmailGroups } from '../common/account-duplicates.ts'
import { stateDir } from '../common/config.ts'
import type { PluginConfig } from '../common/types.ts'
import { agyBinDiagnostics } from '../runtime/agy/bin.ts'
import { describeAgyAutoUpdate } from './auto-updater.ts'
import { describeStartupCost } from './boot-maintenance.ts'
import { agyMcpConfigPath } from './mcp-bridge.ts'
import type { ModelCatalog } from './models.ts'
import type { SessionStore } from './sessions.ts'

export interface DoctorDeps {
  cfg: () => PluginConfig; bin: () => string | null; version: () => string | null
  catalog: () => ModelCatalog; store: () => SessionStore; recentLines: () => readonly string[]
  accounts?: () => readonly { id: string; dir?: string; systemHome?: boolean }[]
  effortUnsupported?: () => readonly string[]
}

const NON_DIGITS_RE = /[^0-9]/g
const REDACT_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/https:\/\/accounts\.google\.com\/\S+/g, '<auth-url-redacted>'],
  [/\b4\/[0-9A-Za-z._-]{16,}/g, '4/<code-redacted>'],
  [/ya29\.[A-Za-z0-9._-]+/g, '<oauth-token-redacted>'],
  [/Bearer\s+\S+/gi, 'Bearer <redacted>'],
  [/\b1\/\/0[A-Za-z0-9._-]{10,}/g, '<oauth-refresh-token-redacted>'],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/g, '<api-key-redacted>'],
  [/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g, '<jwt-redacted>'],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, '<api-key-redacted>'],
  [/\bGOCSPX-[A-Za-z0-9_-]{10,}\b/g, '<api-key-redacted>'],
  [/\b((?:proxy-)?authorization|cookie|set-cookie|x-api-key)\s*:\s*[^\r\n]+/gi, '$1: <redacted>'],
  [/([?&](?:access_token|refresh_token|id_token|token|api_key|apikey|client_secret|key)=)[^&\s]+/gi, '$1<redacted>'],
  [/\b(?:https?|socks[45]):\/\/[^\s/]*:[^\s/@]*@[^\s]+/gi, '<proxy-url-redacted>'],
]

export function redactProxyUrl(url: string): string {
  if (!url) return url
  try {
    const u = new URL(url)
    if (!u.username && !u.password) return url
    if (u.username) u.username = '***'
    if (u.password) u.password = '***'
    return u.toString()
  } catch { return '<proxy-url-redacted>' }
}

export function redactLine(line: string): string {
  let out = line
  for (const [re, rep] of REDACT_RULES) out = out.replace(re, rep)
  return out
}

export function writeDoctorReport(deps: DoctorDeps): string {
  const cfg = deps.cfg(), cat = deps.catalog().get(), bindings = deps.store().all(), bin = deps.bin()
  const lines = ['# dsh-agy-link diagnostic report', '', `- generated: ${new Date().toISOString()}`, `- agy binary: ${bin ?? 'NOT FOUND'}`, `- agy version: ${deps.version() ?? 'unknown'}`]
  if (bin === null) {
    const diag = agyBinDiagnostics(cfg)
    lines.push(`- agy lookup: NOT FOUND — probed ${diag.probed.length} location(s)`, ...diag.probed.map((p) => '  - ' + p), `- agy lookup: install hint — ${diag.installHint}`, '- agy lookup: override — set plugin config agyBin, or the DSH_AGY_BIN environment variable')
  }
  const cloudCode = (cfg.cloudCodeUrl || process.env.CLOUD_CODE_URL || '').trim()
  lines.push(
    `- agy auto-updater: ${cfg.suppressAgyAutoUpdate ? describeAgyAutoUpdate() : 'not suppressed (suppressAgyAutoUpdate=false)'}`,
    `- cloudcode endpoint: ${cloudCode ? redactProxyUrl(cloudCode) : 'default upstream'}`,
  )
  const cfgDump: Record<string, unknown> = { ...cfg, extraArgs: cfg.extraArgs.length }
  if (typeof cfgDump.proxyUrl === 'string' && cfgDump.proxyUrl) cfgDump.proxyUrl = redactProxyUrl(cfgDump.proxyUrl)
  if (typeof cfgDump.cloudCodeUrl === 'string' && cfgDump.cloudCodeUrl) cfgDump.cloudCodeUrl = redactProxyUrl(cfgDump.cloudCodeUrl)
  if (typeof cfgDump.agySettings === 'string' && cfgDump.agySettings) cfgDump.agySettings = redactLine(cfgDump.agySettings)
  lines.push(`- plugin config: ${JSON.stringify(cfgDump)}`, `- catalog: ${cat.source} — ${cat.models.length} models${cat.lastError === undefined ? '' : ' — error: ' + cat.lastError}`)
  for (const m of cat.models) lines.push(`  - ${m.id}${m.efforts ? ` [${m.efforts.join('/')}]` : ''}`)
  const effortLess = deps.effortUnsupported?.() ?? []
  if (effortLess.length > 0) lines.push('- effort-unsupported (learned from agy refusals): ' + effortLess.join(', '))
  lines.push('- conversation bindings: ' + Object.keys(bindings).length)
  for (const [k, b] of Object.entries(bindings)) lines.push(`  - ${k} -> ${b.conversationId} @ ${new Date(b.updatedAt).toISOString()}`)
  if (deps.accounts) {
    const accs = deps.accounts() as never
    try { for (const g of findDuplicateEmailGroups(accs)) lines.push(`- duplicate account: ${g.email} -> ${g.aliases.join(', ')} (shares one quota; remove the extra row)`) } catch { /* ignore */ }
    try { lines.push(...describeStartupCost(agyMcpConfigPath('', process.env), accs)) } catch { /* ignore */ }
  }
  lines.push(`- node: ${process.version} — ${process.platform} ${process.arch}`, '', '## last stream-json stdout (redacted, tail)', '', '```')
  for (const l of deps.recentLines().slice(-400)) lines.push(redactLine(l))
  lines.push('```', '')
  const dir = join(stateDir(), 'diagnostics')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try { chmodSync(dir, 0o700) } catch { /* best effort */ }
  const file = join(dir, 'doctor-' + new Date().toISOString().replace(NON_DIGITS_RE, '').slice(0, 14) + '.md')
  writeFileSync(file, lines.join('\n'), { encoding: 'utf8', mode: 0o600 })
  try { chmodSync(file, 0o600) } catch { /* best effort */ }
  return file
}
