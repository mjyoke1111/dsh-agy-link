import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { effectiveFamilyCooldown, type AccountPlanTier, type ModelFamily } from '../../common/pool-types.ts'
import { QUOTA_FAMILIES, accountAuthState, accountCoolingFamilies, normalizeModelFamily } from '../../common/quota-bench.ts'
import { redactProxyUrl } from '../diagnostics.ts'
import { err, ok, type CommandContext, type CommandDeps } from './shared.ts'

type PoolLookup = { getAccount(id: string): { id: string } | undefined; getAccounts(): readonly { id: string; alias?: string; email?: string }[] }
const FAMILY_LABELS: Record<string, string> = { google: 'Gemini', argon: 'Argon', anthropic: 'Claude', openai: 'GPT-OSS' }
const PLAN_TIERS: readonly AccountPlanTier[] = ['pro', 'ultra', 'free', 'enterprise']

const fmtQuota = (q?: { remainingFraction?: number; weeklyFraction?: number }): string =>
  q?.remainingFraction !== undefined ? `${Math.round(q.remainingFraction * 100)}%` : q?.weeklyFraction !== undefined ? `${Math.round(q.weeklyFraction * 100)}% (7d)` : 'unknown'

function resolveAccountId(pool: PoolLookup, selector: string): { id: string } | { error: string } {
  const exact = pool.getAccount(selector)
  if (exact) return { id: exact.id }
  const needle = selector.toLowerCase()
  const matches = pool.getAccounts().filter((a) => [a.alias, a.email].some((v) => typeof v === 'string' && v.trim().toLowerCase() === needle))
  return matches.length === 1 ? { id: matches[0]!.id } : { error: matches.length > 1 ? `Multiple accounts match "${selector}"; use an account ID from /agy pool.` : `Account ${selector} not found` }
}

function splitSelectorAndFamily(pool: PoolLookup, tail: readonly string[]): { selector: string; family?: ModelFamily; invalidFamily?: string } {
  const full = tail.join(' ').trim()
  if (!full || tail.length < 2 || !('error' in resolveAccountId(pool, full))) return { selector: full }
  const last = tail.at(-1)!, fam = normalizeModelFamily(last), prefix = tail.slice(0, -1).join(' ').trim()
  if (fam) return { selector: prefix, family: fam }
  if (tail.length === 2 && !('error' in resolveAccountId(pool, tail[0]!))) return { selector: tail[0]!, invalidFamily: last }
  if (prefix && !('error' in resolveAccountId(pool, prefix))) return { selector: prefix, invalidFamily: last }
  return { selector: full }
}

function renderPool(deps: CommandDeps): CommandResult {
  const pool = deps.pool?.()
  if (!pool) return ok('Account pool not enabled.')
  const accounts = pool.getAccounts(), data = pool.getPoolData(), now = Date.now()
  const lines = [`**Antigravity Account Pool (${accounts.length} accounts, mode: ${data.mode})**`]
  accounts.forEach((a, i) => {
    const qA = a.quotas.argon?.weeklyFraction ?? a.quotas.argon?.remainingFraction
    const quotaLine = `   - Quota: Gemini ${fmtQuota(a.quotas.google)} | Claude ${fmtQuota(a.quotas.anthropic)} | GPT-OSS ${fmtQuota(a.quotas.openai)}${qA !== undefined ? ` | Argon ${Math.round(qA * 100)}%` : ''}`
    const cooling = accountCoolingFamilies(a, now)
    const activeFams = QUOTA_FAMILIES.filter((f) => data.resolvedActiveAccountIds?.[f] === a.id).map((f) => FAMILY_LABELS[f] ?? f)
    let statusText = '   - Status: 🟢 Ready'
    if (!a.enabled) statusText = '   - Status: ⏸️ Disabled'
    else if (accountAuthState(a) === 'review') statusText = `   - Status: 🟡 Verifying sign-in (${a.authError || 'background re-check'})`
    else if (accountAuthState(a) !== 'healthy') statusText = `   - Status: 🔴 Auth required (${a.authError || a.quotaUnavailable?.reason || 'sign in again'})`
    else if (cooling.length) {
      statusText = `   - ⚠️ ${cooling.map((f) => { const cd = effectiveFamilyCooldown(a, f); return `${FAMILY_LABELS[f] ?? f} cooling (${cd && cd.cooldownUntil > now ? `${Math.ceil((cd.cooldownUntil - now) / 1000)}s: ${cd.reason}` : 'quota reset'})` }).join('; ')}`
    }
    const proxy = a.proxyUrl ? redactProxyUrl(a.proxyUrl) : deps.cfg().proxyUrl ? redactProxyUrl(deps.cfg().proxyUrl) : 'system default'
    lines.push(`${i + 1}. **${a.alias}** (${a.email || 'email unknown'}; id: \`${a.id}\`)${a.id === data.primaryAccountId ? ' ⭐ primary' : ''}${activeFams.length ? ` · ⚡ ${activeFams.join(', ')}` : ''}`, `   - Proxy: ${proxy}`, quotaLine, statusText)
  })
  return ok(lines.join('\n'))
}

export async function handlePool(deps: CommandDeps, ctx: CommandContext): Promise<CommandResult> {
  const { sub, arg } = ctx, tail = (ctx.parts ?? []).slice(1)
  if (sub === 'pool' || sub === 'accounts') return renderPool(deps)
  if (sub === 'refresh-quota') {
    const quota = deps.quota?.()
    if (!quota) return err('Quota service not available')
    await quota.refreshAllQuotas(true)
    await deps.catalog().forceRefresh().catch(() => undefined)
    deps.notifyPicker?.()
    return ok('Refreshed quota statistics and model catalog for all accounts in pool.')
  }
  const pool = deps.pool?.()
  if (!pool) return err('Account pool not available')
  if (sub === 'use' || sub === 'set-active') {
    if (!tail.length) return err('usage: /agy use <id|alias> [family]')
    const split = splitSelectorAndFamily(pool, tail)
    if (split.invalidFamily) return err(`Unknown model family "${split.invalidFamily}". Expected: gemini, argon, claude, gpt.`)
    const res = resolveAccountId(pool, split.selector)
    if ('error' in res) return err(res.error)
    const fam: ModelFamily = split.family ?? 'google', prev = pool.getActiveAccountId(fam)
    if (!pool.setActiveAccount(res.id, fam)) return err(`Account ${res.id} not found or not eligible for ${FAMILY_LABELS[fam] ?? fam} (disabled / cooling / auth required)`)
    if (res.id === prev) deps.notifyPicker?.()
    return ok(`Active account for **${FAMILY_LABELS[fam] ?? fam}** set to **${res.id}** — model picker synced.`)
  }
  if (sub === 'enable-account' || sub === 'disable-account') {
    const sel = tail.join(' ').trim()
    if (!sel) return err(`usage: /agy ${sub} <id|alias>`)
    const res = resolveAccountId(pool, sel)
    if ('error' in res) return err(res.error)
    const enabled = sub === 'enable-account', prev = pool.getActiveAccountId('google'), okSet = pool.setAccountEnabled(res.id, enabled)
    if (okSet && !(typeof pool.onAccountSwitch === 'function' && pool.getActiveAccountId('google') !== prev)) deps.notifyPicker?.()
    return okSet ? ok(`${enabled ? 'Enabled' : 'Disabled'} account ${res.id}`) : err(`Account ${arg} not found`)
  }
  if (sub === 'add-account') {
    const acc = pool.createAccountSlot(tail.join(' ').trim() || undefined)
    pool.markAuthRequired(acc.id, 'not signed in yet — complete the terminal login')
    return ok([`**Account slot created: [${acc.alias}]** (id: \`${acc.id}\`)`, `- Isolated directory: \`${acc.dir}\``, `- Run \`/agy auth ${acc.id}\` to authenticate this Google account.`, '- The slot stays OUT of rotation (authRequired) until the login completes and a quota refresh verifies it.', '- Once logged in, run: `/agy pool` or click 🔄 Refresh Quota in WebUI.'].join('\n'))
  }
  if (sub === 'clear-cooldown') {
    let targetId: string | undefined, targetFamily: ModelFamily | undefined
    if (tail.length) {
      const full = tail.join(' ').trim(), singleFam = tail.length === 1 && !pool.getAccount(full) ? normalizeModelFamily(full) : undefined
      if (singleFam) targetFamily = singleFam
      else {
        const split = splitSelectorAndFamily(pool, tail)
        if (split.invalidFamily) return err(`Unknown model family "${split.invalidFamily}". Expected: gemini, argon, claude, gpt.`)
        const res = resolveAccountId(pool, split.selector)
        if ('error' in res) return err(res.error)
        targetId = res.id; targetFamily = split.family
      }
    }
    pool.clearCooldown(targetId, targetFamily, true)
    deps.notifyPicker?.()
    return ok('Cleared cooldown timers and any active low-quota bench (until the next quota refresh).')
  }
  if (sub === 'remove-account') {
    const sel = tail.join(' ').trim()
    if (!sel) return err('usage: /agy remove-account <id|alias>')
    const res = resolveAccountId(pool, sel)
    if ('error' in res) return err(res.error)
    const prev = pool.getActiveAccountId('google'), okDel = pool.deleteAccount(res.id)
    if (okDel) {
      deps.store().cleanupStaleAccounts?.(new Set(pool.getAccounts().map((a) => a.id)))
      if (!(typeof pool.onAccountSwitch === 'function' && pool.getActiveAccountId('google') !== prev)) deps.notifyPicker?.()
    }
    return okDel ? ok(`Removed account ${res.id}`) : err(`Account ${res.id} not found`)
  }
  if (sub === 'plan') {
    if (tail.length < 2) return err('usage: /agy plan <id|alias> <pro|ultra|free|enterprise|auto>')
    const sel = tail.slice(0, -1).join(' ').trim(), tok = (tail.at(-1) ?? '').toLowerCase(), res = resolveAccountId(pool, sel)
    if ('error' in res) return err(res.error)
    if (tok === 'auto' || tok === 'reset') { pool.setPlanTierOverride(res.id, undefined); return ok(`Plan badge for **${res.id}** follows the inferred tier again (pin cleared).`) }
    const tier = PLAN_TIERS.find((t) => t === tok)
    if (!tier) return err(`Unknown plan "${tok}". Expected: pro, ultra, free, enterprise, auto.`)
    if (!pool.setPlanTierOverride(res.id, tier)) return err(`Account ${sel} not found`)
    deps.notifyPicker?.()
    return ok([`Plan badge for **${res.id}** pinned to **${tier}**.`, '- Overrides both ACP-detected and inferred plan tiers until you clear it.', `- Clear it with \`/agy plan ${sel} auto\`.`].join('\n'))
  }
  return err(`Unknown pool command \`${sub}\`.`)
}
