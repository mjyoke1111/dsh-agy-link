// /agy config: permission mode, effort, dispatch guards, parallelism and workspace.
import { isAbsolute } from 'node:path'
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { isEffortId, REASONING_EFFORTS } from '../../common/reasoning.ts'
import { credentialSlotMutex, fastPathRunCount } from '../credential-slot.ts'
import { err, ok, type CommandContext, type CommandDeps } from './shared.ts'

export function handleConfig(deps: CommandDeps, ctx: CommandContext): CommandResult {
  const { sub, arg, raw } = ctx

  if (sub === 'mode') {
    const val = arg.toLowerCase()
    if (val === '') {
      return ok(`Current permission mode: **${deps.cfg().permissionMode}** (usage: /agy mode <skip|auto|plan|accept-edits>)`)
    }
    if (!['skip', 'auto', 'plan', 'accept-edits'].includes(val)) {
      return err('usage: /agy mode <skip|auto|plan|accept-edits>')
    }
    deps.setOverride('permissionMode', val)
    return ok('Permission mode set to **' + val + '** — effective next turn.')
  }

  if (sub === 'sandbox') {
    const val = arg.toLowerCase()
    if (val === '') {
      return ok(`Current terminal sandbox: **${deps.cfg().sandbox ? 'on' : 'off'}** (usage: /agy sandbox <on|off>)`)
    }
    if (val !== 'on' && val !== 'off') {
      return err('usage: /agy sandbox <on|off>')
    }
    const on = val === 'on'
    deps.setOverride('sandbox', on)
    return ok(`Terminal sandbox set to **${val}** — effective next turn.`)
  }

  if (sub === 'agent') {
    const rawAgent = (raw ?? '').trim().replace(/^(?:\/agy\s+)?agent\s*/i, '').trim()
    const target = rawAgent !== '' ? rawAgent : arg
    const lowered = target.toLowerCase()
    if (target === '') {
      const cur = deps.cfg().agent.trim()
      return ok('Current custom agent: **' + (cur !== '' ? cur : '(default)') + '** (usage: /agy agent <name|off>)')
    }
    if (lowered === 'off' || lowered === 'clear' || lowered === 'default') {
      deps.setOverride('agent', '')
      return ok('Custom agent cleared (back to default agy agent) — effective next turn.')
    }
    deps.setOverride('agent', target)
    return ok(`Custom agent set to **${target}** — effective next turn.`)
  }

  if (sub === 'settings') {
    const rawVal = (raw ?? '').trim().replace(/^(?:\/agy\s+)?settings\s*/i, '').trim()
    const target = rawVal !== '' ? rawVal : arg
    const lowered = target.toLowerCase()
    if (target === '' || lowered === 'show') {
      const cur = deps.cfg().agySettings.trim()
      return ok('Current `--settings` override: ' + (cur !== '' ? '`' + cur + '`' : '*(none)*'))
    }
    if (lowered === 'off' || lowered === 'clear') {
      deps.setOverride('agySettings', '')
      return ok('Cleared `--settings` override.')
    }
    if (target.startsWith('{')) {
      try {
        const parsed = JSON.parse(target)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return err('inline --settings JSON must be a plain object')
        }
      } catch (e) {
        return err('invalid inline JSON for --settings: ' + (e instanceof Error ? e.message : String(e)))
      }
    }
    deps.setOverride('agySettings', target)
    return ok('`--settings` override updated — effective next turn.')
  }

  if (sub === 'transport') {
    const cur = deps.cfg().transport
    const lowered = arg.toLowerCase()
    if (lowered === '' || lowered === 'status') {
      const st = deps.acpStatus?.()
      const extra = st ? ` (ACP active processes: ${st.activeProcesses}, sessions: ${st.sessions})` : ''
      return ok(`Current transport: **${cur}**${extra} (usage: /agy transport <cli|acp>)`)
    }
    const mode = arg.toLowerCase()
    if (mode !== 'cli' && mode !== 'acp') {
      return err('usage: /agy transport <cli|acp|status>')
    }
    deps.setOverride('transport', mode)
    return ok(`Transport set to **${mode}** — effective next turn.`)
  }

  if (sub === 'wakeup') {
    const cur = deps.cfg().backgroundWakeup
    if (arg === '' || arg === 'status') {
      const st = deps.backgroundStatus?.()
      const extra = st
        ? ` (watches: ${st.activeWatches}, timers: ${st.pendingTimers}, tasks: ${st.pendingTasks})`
        : ''
      return ok(`Cross-turn background wakeup: **${cur ? 'on' : 'off'}**${extra} (usage: /agy wakeup <on|off|status>)`)
    }
    const val = arg.toLowerCase()
    if (val !== 'on' && val !== 'off') {
      return err('usage: /agy wakeup <on|off|status>')
    }
    deps.setOverride('backgroundWakeup', val === 'on')
    return ok(`Cross-turn background wakeup set to **${val}**.`)
  }

  if (sub === 'effort') {
    if (arg === '') {
      const cur = deps.cfg().defaultEffort || 'model default'
      return ok(`Current default effort: **${cur}** (usage: /agy effort <${REASONING_EFFORTS.join('|')}|default>)`)
    }
    const normalized = arg.toLowerCase()
    if (normalized !== 'default' && !isEffortId(normalized)) {
      return err(`usage: /agy effort <${REASONING_EFFORTS.join('|')}|default>`)
    }
    deps.setOverride('defaultEffort', normalized === 'default' ? '' : normalized)
    deps.notifyPicker?.()
    return ok('Default effort set to **' + (normalized === 'default' ? 'model default' : normalized) + '**.')
  }

  if (sub === 'quota-poll' || sub === 'quota-interval') {
    const curMin = Math.round(deps.cfg().quotaPollIntervalMs / 60_000)
    if (arg === '') {
      return ok(
        `Background full quota scan interval: **${curMin} min** (usage: /agy config quota-poll <minutes>)\n` +
          'Note: the active account is **refreshed immediately after each turn** (5-minute throttle), so this interval only controls full-pool scan cadence, not displayed data freshness.',
      )
    }
    const minutes = Number(arg)
    if (!Number.isFinite(minutes) || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      return err('usage: /agy config quota-poll <1-1440>')
    }
    deps.setOverride('quotaPollIntervalMs', minutes * 60_000)
    return ok(`Background full quota scan interval set to **${minutes} min** — effective next scheduled cycle.`)
  }

  if (sub === 'dispatch' || sub === 'dispatch-retries') {
    const cfg = deps.cfg()
    const mutex = credentialSlotMutex
    if (arg === '') {
      const cap = cfg.dispatchTimeoutMinutes > 0 ? `${cfg.dispatchTimeoutMinutes} min/attempt` : 'unlimited (wait indefinitely)'
      const lines = [
        '**Agy dispatch guards**',
        `- Hard timeout: **${cap}** (retries: ${cfg.dispatchRetries}${cfg.dispatchTimeoutMinutes > 0 ? `, total window ≈ ${(1 + cfg.dispatchRetries) * cfg.dispatchTimeoutMinutes} min` : ''})`,
        '- Same-account parallelism: **' + (cfg.parallelSameAccount ? 'on (fast path, multiple sessions run the same account concurrently)' : 'off (at most 1 agy process at a time)') + '**',
        `- Max concurrency: **${cfg.maxConcurrent > 0 ? `${cfg.maxConcurrent} ${cfg.maxConcurrent === 1 ? 'stream' : 'streams'}` : 'unlimited (native concurrency)'}**`,
        `- Credential-slot queue: **${mutex.waiting} waiting / ${mutex.pending - mutex.waiting} active**, same-identity parallel active: **${fastPathRunCount()}** (primary fast path + secondary shared-auth leases)`,
        '- While queued: Stop cancels immediately; missed wakeups self-heal within 5s; heartbeat logs every 2 min',
        '- Update: `/agy dispatch <minutes|off>` · `/agy dispatch-retries <count>` · `/agy parallel <on|off>`',
      ]
      return ok(lines.join('\n'))
    }
    if (sub === 'dispatch') {
      const val = arg.toLowerCase()
      if (val === 'off' || val === '0') {
        deps.setOverride('dispatchTimeoutMinutes', 0)
        return ok('Dispatch hard timeout disabled: queued requests will wait indefinitely (still cancellable via Stop, self-healing, with heartbeat logs).')
      }
      const minutes = Number(val)
      if (!Number.isFinite(minutes) || minutes <= 0 || !Number.isInteger(minutes)) {
        return err('usage: /agy dispatch <minutes|off>')
      }
      deps.setOverride('dispatchTimeoutMinutes', minutes)
      return ok(
        `Dispatch hard timeout set to **${minutes} min/attempt** (with ${cfg.dispatchRetries} retries, total window ≈ ${(1 + cfg.dispatchRetries) * minutes} min) — effective next turn.`,
      )
    }
    const retries = Number(arg)
    if (!Number.isFinite(retries) || retries < 0 || !Number.isInteger(retries) || retries > 10) {
      return err('usage: /agy dispatch-retries <0-10>')
    }
    deps.setOverride('dispatchRetries', retries)
    const cap = cfg.dispatchTimeoutMinutes > 0 ? ` (total window ≈ ${(1 + retries) * cfg.dispatchTimeoutMinutes} min)` : ''
    return ok(`Dispatch retries set to **${retries}**${cap} — effective next turn.`)
  }

  if (sub === 'parallel') {
    const val = arg.toLowerCase()
    if (val === '') {
      const on = deps.cfg().parallelSameAccount
      return ok(`Current same-account parallelism: **${on ? 'on' : 'off'}** (usage: /agy parallel <on|off>)`)
    }
    if (val !== 'on' && val !== 'off') {
      return err('usage: /agy parallel <on|off>')
    }
    const on = val === 'on'
    deps.setOverride('parallelSameAccount', on)
    return ok(
      on
        ? 'Same-account parallelism **enabled**: multiple sessions on the same account run agy concurrently (without an exclusive credential slot), serializing only on account switch — effective next turn.'
        : 'Same-account parallelism **disabled**: reverted to at most 1 agy process at a time (fully serialized) — effective next turn.',
    )
  }

  if (sub === 'max-concurrent') {
    const val = arg.toLowerCase()
    if (val === '') {
      const cur = deps.cfg().maxConcurrent
      return ok(`Current max concurrency: **${cur > 0 ? `${cur} ${cur === 1 ? 'stream' : 'streams'}` : 'off (unlimited, native concurrency)'}** (usage: /agy max-concurrent <1-64|off>)`)
    }
    if (val === 'off' || val === '0') {
      deps.setOverride('maxConcurrent', 0)
      return ok('Max concurrency limit removed: **unlimited** (native agy concurrency; Google rate limits and account cooldowns regulate naturally) — effective next turn.')
    }
    const n = Number(val)
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 64) {
      return err('usage: /agy max-concurrent <1-64|off>')
    }
    deps.setOverride('maxConcurrent', n)
    return ok(`Max concurrency set to **${n}** ${n === 1 ? 'stream' : 'streams'} — effective next turn.`)
  }

  if (sub === 'workspace') {
    const rawPath = (raw ?? '').trim().replace(/^(?:\/agy\s+)?workspace\s*/i, '').trim()
    const target = (rawPath !== '' ? rawPath : arg).replace(/^(['"])(.*)\1$/, '$2').trim()
    const lowered = target.toLowerCase()
    if (target === '') return ok('Current workspace: ' + (deps.cfg().workspaceRoot !== '' ? deps.cfg().workspaceRoot : '(session cwd / process cwd)'))
    if (lowered === 'default' || lowered === 'clear') {
      deps.setOverride('workspaceRoot', '')
      return ok('Workspace reset to session cwd / process cwd.')
    }
    if (!isAbsolute(target)) return err('workspace must be an absolute path (or `default` to clear)')
    deps.setOverride('workspaceRoot', target)
    return ok('Workspace set to **' + target + '** — effective next turn.')
  }

  if (sub === 'add-dir' || sub === 'add-dirs') {
    const restRaw = (raw ?? '').trim().replace(/^(?:\/agy\s+)?add-dirs?\s*/i, '').trim()
    const lowered = restRaw.toLowerCase()
    const current = [...(deps.cfg().addDirs ?? [])]
    if (restRaw === '' || lowered === 'list') {
      const body = current.length === 0
        ? '*(none)*'
        : current.map((d) => `- \`${d}\``).join('\n')
      return ok(`**Extra Workspace Directories (\`--add-dir\`)**\n${body}\n\nUsage: \`/agy add-dir [list | add <absPath> | remove <path> | clear]\``)
    }
    if (lowered === 'clear') {
      deps.setOverride('addDirs', [])
      return ok('Cleared all extra `--add-dir` directories — effective next turn.')
    }
    if (/^add\s+/i.test(restRaw)) {
      const target = restRaw.replace(/^add\s+/i, '').replace(/^(['"])(.*)\1$/, '$2').trim()
      if (target === '' || !isAbsolute(target) || /[\r\n\0]/.test(target)) {
        return err('usage: /agy add-dir add <absolute-path> (must be an absolute path without control characters)')
      }
      if (current.includes(target)) {
        return ok(`Directory already in \`addDirs\`: **${target}**`)
      }
      deps.setOverride('addDirs', [...current, target])
      return ok(`Added extra workspace directory **${target}** — effective next turn.`)
    }
    if (/^(?:remove|rm|del)\s+/i.test(restRaw)) {
      const target = restRaw.replace(/^(?:remove|rm|del)\s+/i, '').replace(/^(['"])(.*)\1$/, '$2').trim()
      if (target === '') return err('usage: /agy add-dir remove <path>')
      const next = current.filter((d) => d !== target)
      if (next.length === current.length) return err(`Directory not found in \`addDirs\`: \`${target}\``)
      deps.setOverride('addDirs', next)
      return ok(`Removed extra workspace directory **${target}** — effective next turn.`)
    }
    return err('usage: /agy add-dir [list | add <absPath> | remove <path> | clear]')
  }

  return err(`Unknown config command \`${sub}\`.`)
}
