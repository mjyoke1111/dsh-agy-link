#!/usr/bin/env node
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { readSwarmStatus } from '../src/host/commands/swarm-status.ts'
import { EventMapper } from '../src/provider/mapper/event-mapper.ts'
import { inspectEcosystem } from '../src/features/ecosystem/inventory.ts'
import { PoolStore } from '../src/domain/accounts/store.ts'
import { en, zh, es, ja, ar } from '../src/client/locales.ts'

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(ts|mts|js|mjs)$/.test(e.name)) out.push(p)
  }
  return out
}

function measureLoc() {
  const files = walk('src')
  let total = 0, code = 0, bytes = 0
  for (const f of files) {
    const txt = readFileSync(f, 'utf8')
    bytes += Buffer.byteLength(txt)
    const lines = txt.split('\n')
    total += lines.length
    let inBlock = false
    for (const raw of lines) {
      const t = raw.trim()
      if (!t) continue
      if (inBlock) { if (t.includes('*/')) inBlock = false; continue }
      if (t.startsWith('//')) continue
      if (t.startsWith('/*')) { if (!t.includes('*/')) inBlock = true; continue }
      code++
    }
  }
  const dist = {}
  let distTotal = 0
  for (const name of ['index.js', 'client.js', 'cli-image.mjs', 'bridge.mjs', 'mcp-sanitize.mjs']) {
    try { const s = statSync(join('dist', name)).size; dist[name] = s; distTotal += s } catch {}
  }
  dist.total = distTotal
  return { files: files.length, totalLines: total, codeLines: code, srcBytes: bytes, dist }
}

const tmp = mkdtempSync(join(tmpdir(), 'agy-bench-'))
try {
  // 1. Swarm scan: 50 non-swarm 400KB logs + 5 swarm workers + 1 coordinator
  const brain = join(tmp, '.gemini', 'antigravity-cli', 'brain')
  const padLine = JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'x'.repeat(2000) }) + '\n'
  const bigNonSwarm = JSON.stringify({ type: 'USER_INPUT', content: 'normal chat session' }) + '\n' + padLine.repeat(180)
  for (let i = 0; i < 50; i++) {
    const d = join(brain, `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`, '.system_generated', 'logs')
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'transcript.jsonl'), bigNonSwarm, 'utf8')
  }
  const coordId = 'aaaaaaaa-1111-2222-3333-444444444444'
  const coordDir = join(brain, coordId, '.system_generated', 'logs')
  mkdirSync(coordDir, { recursive: true })
  const nowIso = new Date().toISOString()
  writeFileSync(join(coordDir, 'transcript.jsonl'), [
    JSON.stringify({ type: 'USER_INPUT', content: '/swarm bench', created_at: nowIso }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: nowIso, tool_calls: [
      { name: 'swarm', args: { action: '"title"', title: '"Perf Benchmark"' } },
      { name: 'post_message', args: { text: '"Benchmark kickoff"' } },
    ] }),
  ].join('\n') + '\n')
  for (let i = 0; i < 5; i++) {
    const d = join(brain, `bbbbbbbb-1111-2222-3333-${String(i).padStart(12, '0')}`, '.system_generated', 'logs')
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'transcript.jsonl'), [
      JSON.stringify({ type: 'USER_INPUT', content: '[swarm] new board message' }),
      JSON.stringify({ type: 'USER_INPUT', content: `sender=${coordId} for @worker-${i}: bench` }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: nowIso, tool_calls: [
        { name: 'post_message', args: { text: `"Worker ${i} progress"` } },
        { name: 'run_command', args: { toolSummary: `"Step ${i}"` } },
      ] }),
    ].join('\n') + '\n')
  }
  const tSwarmCold0 = performance.now()
  const swarmRes = readSwarmStatus({ homes: [tmp], mode: 'status', windowMinutes: 90 })
  const swarmColdMs = performance.now() - tSwarmCold0
  const tSwarmWarm0 = performance.now()
  for (let i = 0; i < 20; i++) readSwarmStatus({ homes: [tmp], mode: 'status', windowMinutes: 90 })
  const swarmWarmAvgMs = (performance.now() - tSwarmWarm0) / 20

  // 2. Ecosystem inventory scan (30 skills x 20 scans)
  const ecoHome = join(tmp, 'eco')
  for (let i = 0; i < 30; i++) {
    const sd = join(ecoHome, '.agents', 'skills', `skill-${i}`)
    mkdirSync(sd, { recursive: true })
    writeFileSync(join(sd, 'SKILL.md'), `---\nname: skill-${i}\ndescription: Benchmark skill number ${i}\n---\n# Skill ${i}\nBody content.\n`)
  }
  const tEco0 = performance.now()
  for (let i = 0; i < 20; i++) inspectEcosystem({ primaryHome: ecoHome, workspaceRoot: ecoHome })
  const ecoAvgMs = (performance.now() - tEco0) / 20

  // 3. PoolStore load (20 accounts x 200 loads)
  const storeDir = join(tmp, 'pool')
  mkdirSync(storeDir, { recursive: true })
  writeFileSync(join(storeDir, 'pool.json'), JSON.stringify({
    version: 1,
    activeId: 'acc-0',
    accounts: Array.from({ length: 20 }, (_, i) => ({
      id: `acc-${i}`, label: `Account ${i}`, email: `user${i}@example.com`, dir: join(storeDir, `acc-${i}`), addedAt: Date.now(),
    })),
  }))
  const store = new PoolStore(storeDir)
  const tPool0 = performance.now()
  for (let i = 0; i < 200; i++) store.load()
  const pool200Ms = performance.now() - tPool0

  // 4. EventMapper streaming throughput (4,000 events)
  const tMap0 = performance.now()
  const mapper = new EventMapper({ model: 'gemini-4-neon' })
  let chunks = 0
  for (let i = 0; i < 2000; i++) {
    for (const _ of mapper.map({ kind: 'thought', text: `Thinking step ${i} about architecture optimization.` }, i * 2)) chunks++
    for (const _ of mapper.map({ kind: 'text', text: `Output token chunk ${i} ` }, i * 2 + 1)) chunks++
  }
  const mapperMs = performance.now() - tMap0

  console.log(JSON.stringify({
    loc: measureLoc(),
    localesCheck: { enKeys: Object.keys(en).length, zhKeys: Object.keys(zh).length, esKeys: Object.keys(es).length, jaKeys: Object.keys(ja).length, arKeys: Object.keys(ar).length },
    bench: {
      swarmOk: swarmRes.ok,
      swarmColdMs: Number(swarmColdMs.toFixed(2)),
      swarmWarmAvgMs: Number(swarmWarmAvgMs.toFixed(3)),
      ecosystemAvgMs: Number(ecoAvgMs.toFixed(3)),
      poolStore200LoadsMs: Number(pool200Ms.toFixed(2)),
      eventMapper4kEventsMs: Number(mapperMs.toFixed(2)),
    },
  }, null, 2))
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
