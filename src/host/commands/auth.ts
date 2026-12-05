import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { err, ok, type CommandContext, type CommandDeps } from './shared.ts'

export async function handleAuth(deps: CommandDeps, ctx: CommandContext): Promise<CommandResult> {
  const { sub, parts, raw } = ctx
  if (sub === 'auth') {
    const flow = deps.poolAuth?.()
    if (!flow) return err('auth flow not available')
    const sel = parts.slice(1).join(' ')
    let st
    if (!sel) st = await flow.beginPrimary(deps.cfg().proxyUrl || undefined)
    else {
      const pool = deps.pool?.()
      if (!pool) return err('Account pool not available')
      const matches = pool.getAccounts().filter((a) => [a.id, a.alias, a.email].some((v) => v?.toLowerCase() === sel.toLowerCase()))
      if (matches.length !== 1) return err(matches.length ? 'Multiple accounts match; use an account ID from /agy pool.' : 'Account not found; use /agy pool to list account IDs.')
      const acc = matches[0]!, proxy = acc.proxyUrl || deps.cfg().proxyUrl || undefined
      st = acc.systemHome || !acc.dir ? await flow.beginPrimary(proxy) : await flow.beginAccount(acc.id, proxy)
    }
    if (st.ok && st.url) {
      return ok([st.browserOpened ? '**Google authorization page opened in your browser** — approve access to finish signing in automatically.' : '**Open the URL below to complete Google authorization:**', '', st.url, '', 'After approving, run `/agy auth-status` within 30s to check the login result.', 'Fallback: run `/agy auth-code <code-or-callback-url>` after authorization.'].join('\n'))
    }
    return err(`failed to start the login flow (${st.code ?? 'request_failed'})`)
  }
  if (sub === 'auth-status') {
    const flow = deps.poolAuth?.()
    if (!flow) return err('auth flow not available')
    const st = flow.status()
    if (st.phase === 'done') return ok(`Login completed${st.alias ? ` for ${st.alias}` : ''}.`)
    if (st.phase === 'failed') return err(`Login failed (${st.code ?? 'request_failed'}).`)
    return ok(st.phase === 'waiting' || st.phase === 'exchanging' ? `Login ${st.phase}; authorization is not complete yet.` : 'No login is in progress.')
  }
  if (sub === 'auth-code') {
    const code = parts.slice(1).join(' ').trim().replace(/^(['"])(.*)\1$/, '$2').trim()
    if (!code) return err('usage: /agy auth-code <code-or-callback-url>')
    const flow = deps.poolAuth?.()
    if (!flow) return err('auth flow not available')
    const st = await flow.submitCode(code)
    if (!st.ok) return err(`login failed (${st.code ?? 'request_failed'})`)
    deps.notifyPicker?.()
    return ok('Logged in to Antigravity.')
  }
  if (sub === 'import' || sub === 'import-token') {
    const rest = (raw ?? '').trim().replace(new RegExp(`^(?:/agy\\s+)?${sub}\\s*`, 'i'), '').trim()
    if (!rest) return err('Usage: /agy import <refresh_token_or_json> [alias]')
    const flow = deps.poolAuth?.()
    if (!flow) return err('auth flow not available')
    let tokenStr = rest, alias: string | undefined
    const splitAt = tokenStr.startsWith('{') ? tokenStr.lastIndexOf('}') + 1 : tokenStr.indexOf(' ')
    if (splitAt > 0 && splitAt < tokenStr.length) { alias = tokenStr.slice(splitAt).trim(); tokenStr = tokenStr.slice(0, splitAt).trim() }
    const res = await flow.importRefreshToken(tokenStr, alias, deps.cfg().proxyUrl || undefined)
    if (!res.ok) return err(`Import failed: ${res.error || res.code || 'token invalid or exchange failed'}`)
    deps.notifyPicker?.()
    const label = res.account ? (res.account.alias || res.account.email || res.account.id) : (res.email || 'account')
    return ok(`Successfully imported token for ${label} (${res.isNew ? 'added to pool' : 'updated existing'}).`)
  }
  return err(`Unknown auth command \`${sub}\`.`)
}
