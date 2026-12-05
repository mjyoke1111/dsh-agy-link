import { isAbsolute } from 'node:path'
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { isEffortId, REASONING_EFFORTS } from '../../common/reasoning.ts'
import { credentialSlotMutex, fastPathRunCount } from '../credential-slot.ts'
import { err, ok, type CommandContext, type CommandDeps } from './shared.ts'

const unquote = (s: string): string => s.replace(/^(['"])(.*)\1$/, '$2').trim()
const afterSub = (raw: string | undefined, pattern: RegExp, fallback: string): string => (raw ?? '').trim().replace(pattern, '').trim() || fallback

export function handleConfig(deps: CommandDeps, ctx: CommandContext): CommandResult {
  const { sub, arg, raw } = ctx, val = arg.toLowerCase(), cfg = deps.cfg()
  if (sub === 'mode') {
    if (!val) return ok(`Current permission mode: **${cfg.permissionMode}** (usage: /agy mode <skip|auto|plan|accept-edits>)`)
    if (!['skip', 'auto', 'plan', 'accept-edits'].includes(val)) return err('usage: /agy mode <skip|auto|plan|accept-edits>')
    deps.setOverride('permissionMode', val)
    return ok(`Permission mode set to **${val}** — effective next turn.`)
  }
  if (sub === 'sandbox') {
    if (!val) return ok(`Current terminal sandbox: **${cfg.sandbox ? 'on' : 'off'}** (usage: /agy sandbox <on|off>)`)
    if (val !== 'on' && val !== 'off') return err('usage: /agy sandbox <on|off>')
    deps.setOverride('sandbox', val === 'on')
    return ok(`Terminal sandbox set to **${val}** — effective next turn.`)
  }
  if (sub === 'agent') {
    const target = afterSub(raw, /^(?:\/agy\s+)?agent\s*/i, arg), low = target.toLowerCase()
    if (!target) return ok(`Current custom agent: **${cfg.agent.trim() || '(default)'}** (usage: /agy agent <name|off>)`)
    if (low === 'off' || low === 'clear' || low === 'default') { deps.setOverride('agent', ''); return ok('Custom agent cleared (back to default agy agent) — effective next turn.') }
    deps.setOverride('agent', target)
    return ok(`Custom agent set to **${target}** — effective next turn.`)
  }
  if (sub === 'settings') {
    const target = afterSub(raw, /^(?:\/agy\s+)?settings\s*/i, arg), low = target.toLowerCase()
    if (!target || low === 'show') return ok('Current `--settings` override: ' + (cfg.agySettings.trim() ? '`' + cfg.agySettings.trim() + '`' : '*(none)*'))
    if (low === 'off' || low === 'clear') { deps.setOverride('agySettings', ''); return ok('Cleared `--settings` override.') }
    if (target.startsWith('{')) {
      try { const p = JSON.parse(target); if (!p || typeof p !== 'object' || Array.isArray(p)) return err('inline --settings JSON must be a plain object') }
      catch (e) { return err('invalid inline JSON for --settings: ' + (e instanceof Error ? e.message : String(e))) }
    }
    deps.setOverride('agySettings', target)
    return ok('`--settings` override updated — effective next turn.')
  }
  if (sub === 'transport') {
    if (!val || val === 'status') {
      const st = deps.acpStatus?.()
      return ok(`Current transport: **${cfg.transport}**${st ? ` (ACP active processes: ${st.activeProcesses}, sessions: ${st.sessions})` : ''} (usage: /agy transport <cli|acp>)`)
    }
    if (val !== 'cli' && val !== 'acp') return err('usage: /agy transport <cli|acp|status>')
    deps.setOverride('transport', val)
    return ok(`Transport set to **${val}** — effective next turn.`)
  }
  if (sub === 'wakeup') {
    if (!arg || arg === 'status') {
      const st = deps.backgroundStatus?.()
      return ok(`Cross-turn background wakeup: **${cfg.backgroundWakeup ? 'on' : 'off'}**${st ? ` (watches: ${st.activeWatches}, timers: ${st.pendingTimers}, tasks: ${st.pendingTasks})` : ''} (usage: /agy wakeup <on|off|status>)`)
    }
    if (val !== 'on' && val !== 'off') return err('usage: /agy wakeup <on|off|status>')
    deps.setOverride('backgroundWakeup', val === 'on')
    return ok(`Cross-turn background wakeup set to **${val}**.`)
  }
  if (sub === 'effort') {
    const usage = `/agy effort <${REASONING_EFFORTS.join('|')}|default>`
    if (!arg) return ok(`Current default effort: **${cfg.defaultEffort || 'model default'}** (usage: ${usage})`)
    if (val !== 'default' && !isEffortId(val)) return err(`usage: ${usage}`)
    deps.setOverride('defaultEffort', val === 'default' ? '' : val)
    deps.notifyPicker?.()
    return ok(`Default effort set to **${val === 'default' ? 'model default' : val}**.`)
  }
  if (sub === 'quota-poll' || sub === 'quota-interval') {
    if (!arg) return ok(`Background full quota scan interval: **${Math.round(cfg.quotaPollIntervalMs / 60_000)} min** (usage: /agy config quota-poll <minutes>)\nNote: the active account is **refreshed immediately after each turn** (5-minute throttle), so this interval only controls full-pool scan cadence, not displayed data freshness.`)
    const minutes = Number(arg)
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return err('usage: /agy config quota-poll <1-1440>')
    deps.setOverride('quotaPollIntervalMs', minutes * 60_000)
    return ok(`Background full quota scan interval set to **${minutes} min** — effective next scheduled cycle.`)
  }
  if (sub === 'dispatch' || sub === 'dispatch-retries') {
    if (!arg) {
      const cap = cfg.dispatchTimeoutMinutes > 0 ? `${cfg.dispatchTimeoutMinutes} min/attempt` : 'unlimited (wait indefinitely)'
      const m = credentialSlotMutex
      return ok([
        '**Agy dispatch guards**',
        `- Hard timeout: **${cap}** (retries: ${cfg.dispatchRetries}${cfg.dispatchTimeoutMinutes > 0 ? `, total window ≈ ${(1 + cfg.dispatchRetries) * cfg.dispatchTimeoutMinutes} min` : ''})`,
        `- Same-account parallelism: **${cfg.parallelSameAccount ? 'on (fast path, multiple sessions run the same account concurrently)' : 'off (at most 1 agy process at a time)'}**`,
        `- Max concurrency: **${cfg.maxConcurrent > 0 ? `${cfg.maxConcurrent} ${cfg.maxConcurrent === 1 ? 'stream' : 'streams'}` : 'unlimited (native concurrency)'}**`,
        `- Credential-slot queue: **${m.waiting} waiting / ${m.pending - m.waiting} active**, same-identity parallel active: **${fastPathRunCount()}** (primary fast path + secondary shared-auth leases)`,
        '- While queued: Stop cancels immediately; missed wakeups self-heal within 5s; heartbeat logs every 2 min',
        '- Update: `/agy dispatch <minutes|off>` · `/agy dispatch-retries <count>` · `/agy parallel <on|off>`',
      ].join('\n'))
    }
    if (sub === 'dispatch') {
      if (val === 'off' || val === '0') { deps.setOverride('dispatchTimeoutMinutes', 0); return ok('Dispatch hard timeout disabled: queued requests will wait indefinitely (still cancellable via Stop, self-healing, with heartbeat logs).') }
      const minutes = Number(val)
      if (!Number.isInteger(minutes) || minutes <= 0) return err('usage: /agy dispatch <minutes|off>')
      deps.setOverride('dispatchTimeoutMinutes', minutes)
      return ok(`Dispatch hard timeout set to **${minutes} min/attempt** (with ${cfg.dispatchRetries} retries, total window ≈ ${(1 + cfg.dispatchRetries) * minutes} min) — effective next turn.`)
    }
    const retries = Number(arg)
    if (!Number.isInteger(retries) || retries < 0 || retries > 10) return err('usage: /agy dispatch-retries <0-10>')
    deps.setOverride('dispatchRetries', retries)
    return ok(`Dispatch retries set to **${retries}**${cfg.dispatchTimeoutMinutes > 0 ? ` (total window ≈ ${(1 + retries) * cfg.dispatchTimeoutMinutes} min)` : ''} — effective next turn.`)
  }
  if (sub === 'parallel') {
    if (!val) return ok(`Current same-account parallelism: **${cfg.parallelSameAccount ? 'on' : 'off'}** (usage: /agy parallel <on|off>)`)
    if (val !== 'on' && val !== 'off') return err('usage: /agy parallel <on|off>')
    const on = val === 'on'
    deps.setOverride('parallelSameAccount', on)
    return ok(on ? 'Same-account parallelism **enabled**: multiple sessions on the same account run agy concurrently (without an exclusive credential slot), serializing only on account switch — effective next turn.' : 'Same-account parallelism **disabled**: reverted to at most 1 agy process at a time (fully serialized) — effective next turn.')
  }
  if (sub === 'max-concurrent') {
    if (!val) return ok(`Current max concurrency: **${cfg.maxConcurrent > 0 ? `${cfg.maxConcurrent} ${cfg.maxConcurrent === 1 ? 'stream' : 'streams'}` : 'off (unlimited, native concurrency)'}** (usage: /agy max-concurrent <1-64|off>)`)
    if (val === 'off' || val === '0') { deps.setOverride('maxConcurrent', 0); return ok('Max concurrency limit removed: **unlimited** (native agy concurrency; Google rate limits and account cooldowns regulate naturally) — effective next turn.') }
    const n = Number(val)
    if (!Number.isInteger(n) || n < 1 || n > 64) return err('usage: /agy max-concurrent <1-64|off>')
    deps.setOverride('maxConcurrent', n)
    return ok(`Max concurrency set to **${n}** ${n === 1 ? 'stream' : 'streams'} — effective next turn.`)
  }
  if (sub === 'workspace') {
    const target = unquote(afterSub(raw, /^(?:\/agy\s+)?workspace\s*/i, arg)), low = target.toLowerCase()
    if (!target) return ok('Current workspace: ' + (cfg.workspaceRoot || '(session cwd / process cwd)'))
    if (low === 'default' || low === 'clear') { deps.setOverride('workspaceRoot', ''); return ok('Workspace reset to session cwd / process cwd.') }
    if (!isAbsolute(target)) return err('workspace must be an absolute path (or `default` to clear)')
    deps.setOverride('workspaceRoot', target)
    return ok(`Workspace set to **${target}** — effective next turn.`)
  }
  if (sub === 'add-dir' || sub === 'add-dirs') {
    const rest = (raw ?? '').trim().replace(/^(?:\/agy\s+)?add-dirs?\s*/i, '').trim(), low = rest.toLowerCase(), cur = [...(cfg.addDirs ?? [])]
    if (!rest || low === 'list') return ok(`**Extra Workspace Directories (\`--add-dir\`)**\n${cur.length ? cur.map((d) => `- \`${d}\``).join('\n') : '*(none)*'}\n\nUsage: \`/agy add-dir [list | add <absPath> | remove <path> | clear]\``)
    if (low === 'clear') { deps.setOverride('addDirs', []); return ok('Cleared all extra `--add-dir` directories — effective next turn.') }
    if (/^add\s+/i.test(rest)) {
      const target = unquote(rest.replace(/^add\s+/i, ''))
      if (!target || !isAbsolute(target) || /[\r\n\0]/.test(target)) return err('usage: /agy add-dir add <absolute-path> (must be an absolute path without control characters)')
      if (cur.includes(target)) return ok(`Directory already in \`addDirs\`: **${target}**`)
      deps.setOverride('addDirs', [...cur, target])
      return ok(`Added extra workspace directory **${target}** — effective next turn.`)
    }
    if (/^(?:remove|rm|del)\s+/i.test(rest)) {
      const target = unquote(rest.replace(/^(?:remove|rm|del)\s+/i, ''))
      if (!target) return err('usage: /agy add-dir remove <path>')
      const next = cur.filter((d) => d !== target)
      if (next.length === cur.length) return err(`Directory not found in \`addDirs\`: \`${target}\``)
      deps.setOverride('addDirs', next)
      return ok(`Removed extra workspace directory **${target}** — effective next turn.`)
    }
    return err('usage: /agy add-dir [list | add <absPath> | remove <path> | clear]')
  }
  return err(`Unknown config command \`${sub}\`.`)
}
