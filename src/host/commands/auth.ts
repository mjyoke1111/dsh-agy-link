// /agy auth, auth-status and auth-code — OAuth login orchestration.
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { err, ok, type CommandContext, type CommandDeps } from './shared.ts'

export async function handleAuth(deps: CommandDeps, ctx: CommandContext): Promise<CommandResult> {
  const { sub, arg, parts, raw } = ctx

  if (sub === 'auth') {
    const flow = deps.poolAuth?.()
    if (!flow) return err('auth flow not available')
    const selector = parts.slice(1).join(' ')
    let st
    if (!selector) {
      st = await flow.beginPrimary(deps.cfg().proxyUrl || undefined)
    } else {
      const pool = deps.pool?.()
      if (!pool) return err('Account pool not available')
      const matches = pool.getAccounts().filter((a) =>
        [a.id, a.alias, a.email].some((value) => value?.toLowerCase() === selector.toLowerCase()))
      if (matches.length !== 1) {
        return err(matches.length ? 'Multiple accounts match; use an account ID from /agy pool.' : 'Account not found; use /agy pool to list account IDs.')
      }
      const account = matches[0]!
      st = account.systemHome || !account.dir
        ? await flow.beginPrimary(account.proxyUrl || deps.cfg().proxyUrl || undefined)
        : await flow.beginAccount(account.id, account.proxyUrl || deps.cfg().proxyUrl || undefined)
    }
    if (st.ok && st.url) {
      return ok([
        st.browserOpened
          ? '**Google authorization page opened in your browser** — approve access to finish signing in automatically.'
          : '**Open the URL below to complete Google authorization:**',
        '',
        st.url,
        '',
        'After approving, run `/agy auth-status` within 30s to check the login result.',
        'Fallback: run `/agy auth-code <code-or-callback-url>` after authorization.',
      ].join('\n'))
    }
    return err(`failed to start the login flow (${st.code ?? 'request_failed'})`)
  }

  if (sub === 'auth-status') {
    const flow = deps.poolAuth?.()
    if (!flow) return err('auth flow not available')
    const st = flow.status()
    if (st.phase === 'done') return ok(`Login completed${st.alias ? ` for ${st.alias}` : ''}.`)
    if (st.phase === 'failed') return err(`Login failed (${st.code ?? 'request_failed'}).`)
    if (st.phase === 'waiting' || st.phase === 'exchanging') return ok(`Login ${st.phase}; authorization is not complete yet.`)
    return ok('No login is in progress.')
  }

  if (sub === 'auth-code') {
    const codeInput = parts.slice(1).join(' ').trim().replace(/^(['"])(.*)\1$/, '$2').trim()
    if (codeInput === '') return err('usage: /agy auth-code <code-or-callback-url>')
    const flow = deps.poolAuth?.()
    if (!flow) return err('auth flow not available')
    const st = await flow.submitCode(codeInput)
    if (st.ok) {
      deps.notifyPicker?.()
      return ok('Logged in to Antigravity.')
    }
    return err(`login failed (${st.code ?? 'request_failed'})`)
  }

  if (sub === 'import' || sub === 'import-token') {
    const rest = (raw ?? '').trim().replace(new RegExp(`^(?:/agy\\s+)?${sub}\\s*`, 'i'), '').trim()
    if (!rest) {
      return err('Usage: /agy import <refresh_token_or_json> [alias]')
    }
    const flow = deps.poolAuth?.()
    if (!flow) return err('auth flow not available')

    let tokenStr = rest
    let alias: string | undefined
    if (tokenStr.startsWith('{')) {
      const lastBrace = tokenStr.lastIndexOf('}')
      if (lastBrace !== -1 && lastBrace < tokenStr.length - 1) {
        alias = tokenStr.slice(lastBrace + 1).trim()
        tokenStr = tokenStr.slice(0, lastBrace + 1).trim()
      }
    } else {
      const spaceIdx = tokenStr.indexOf(' ')
      if (spaceIdx !== -1) {
        alias = tokenStr.slice(spaceIdx + 1).trim()
        tokenStr = tokenStr.slice(0, spaceIdx).trim()
      }
    }

    const res = await flow.importRefreshToken(tokenStr, alias, deps.cfg().proxyUrl || undefined)
    if (res.ok) {
      deps.notifyPicker?.()
      const acc = res.account
      const label = acc ? (acc.alias || acc.email || acc.id) : (res.email || 'account')
      return ok(`Successfully imported token for ${label} (${res.isNew ? 'added to pool' : 'updated existing'}).`)
    }
    return err(`Import failed: ${res.error || res.code || 'token invalid or exchange failed'}`)
  }

  return err(`Unknown auth command \`${sub}\`.`)
}
