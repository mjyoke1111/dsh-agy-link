#!/usr/bin/env node
import { performance } from 'node:perf_hooks'
import {
  compactToolAliasesBuffer, compactToolAliasesBufferJs,
  extractAcpStreamSummary, extractAcpStreamSummaryJs,
  isNativeFastActive,
  scanBackgroundSignalsBuffer, scanBackgroundSignalsBufferJs,
} from '../src/common/native-fast.ts'

if (!isNativeFastActive()) {
  console.error('Native rust/agy-link-fast binary is not loaded! Build it before running benchmarks.')
  process.exit(1)
}

function bench(fn, iters = 9) {
  fn()
  fn()
  const times = []
  for (let i = 0; i < iters; i++) {
    const t0 = performance.now()
    fn()
    times.push(performance.now() - t0)
  }
  times.sort((a, b) => a - b)
  return times[Math.floor(times.length / 2)]
}

// Workload 1: 20,000-line ACP JSON-RPC NDJSON raw stdout Buffer framing + event extraction
const ndjsonLines = []
for (let i = 0; i < 20_000; i++) {
  if (i % 10 === 0) {
    ndjsonLines.push(JSON.stringify({
      jsonrpc: '2.0', method: 'session/update',
      params: { sessionId: 'sid-bench', update: { sessionUpdate: 'tool_call_update', toolCallId: `tc-${i}`, name: 'run_command', status: 'completed', rawOutput: i % 50 === 0 ? `Tool is running as a background task with task id: sid-bench/task-${i}` : `Command exited with code 0. Output line ${i}` } },
    }))
  } else {
    ndjsonLines.push(JSON.stringify({
      jsonrpc: '2.0', method: 'session/update',
      params: { sessionId: 'sid-bench', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Streaming token chunk ${i} from Antigravity ACP session. ` } } },
    }))
  }
}
const ndjsonBuf = Buffer.from(ndjsonLines.join('\n') + '\n', 'utf8')

// Workload 2: 50,000 tool-alias compactions/hashings + collision dedup (64-char ACP budget)
const toolBuf = Buffer.from(Array.from({ length: 50_000 }, (_, i) =>
  i % 3 === 0 ? `mcp__github__create_pull_request_review_comment_${i}`
    : i % 3 === 1 ? `mcp__github-mjyoke__update_pull_request_branch_${i}`
      : `mcp__enterprise_observability_server__query_distributed_trace_metrics_endpoint_${i}`,
).join('\n'), 'utf8')

// Workload 3: 50,000 background task/schedule signal scans (handoff + terminal log + finished + task ID)
const sigBuf = Buffer.from(Array.from({ length: 50_000 }, (_, i) => {
  switch (i % 5) {
    case 0: return `Normal build output chunk ${i}: compiled 42 modules in 180ms with zero warnings.`
    case 1: return `Tool is running as a background task with task id: conv-bench/task-${i}\nLogs at /tmp/task-${i}.log`
    case 2: return `Command exited with code 0.\n\nCommand output:\nRunning in background`
    case 3: return `Task id "conv-bench/task-${i}" finished with result: Command exited with code 0.`
    default: return `Command did not finish within 500ms and continues running in the background. Task ID: conv-bench/task-${i}`
  }
}).join('\0'), 'utf8')

// Verify 100% parity before measuring
const sJs = extractAcpStreamSummaryJs(ndjsonBuf), sRs = extractAcpStreamSummary(ndjsonBuf)
if (sJs.parsedFrames !== sRs.parsedFrames || sJs.bgHandoffCount !== sRs.bgHandoffCount || sJs.accumulatedText !== sRs.accumulatedText) {
  throw new Error('ACP summary parity mismatch')
}
if (!compactToolAliasesBufferJs(toolBuf, 44).equals(compactToolAliasesBuffer(toolBuf, 44))) {
  throw new Error('Tool alias compaction parity mismatch')
}
const bJs = scanBackgroundSignalsBufferJs(sigBuf), bRs = scanBackgroundSignalsBuffer(sigBuf)
if (!bJs.flags.equals(bRs.flags)) {
  throw new Error('Background signal buffer parity mismatch')
}

const acpJs = bench(() => extractAcpStreamSummaryJs(ndjsonBuf))
const acpRs = bench(() => extractAcpStreamSummary(ndjsonBuf))

const aliasJs = bench(() => compactToolAliasesBufferJs(toolBuf, 44))
const aliasRs = bench(() => compactToolAliasesBuffer(toolBuf, 44))

const bgJs = bench(() => scanBackgroundSignalsBufferJs(sigBuf))
const bgRs = bench(() => scanBackgroundSignalsBuffer(sigBuf))

const row = (label, before, after) => ({
  workload: label,
  jsMs: Number(before.toFixed(2)),
  rustMs: Number(after.toFixed(2)),
  speedup: `${(before / after).toFixed(2)}x`,
})

console.log(JSON.stringify({
  nativeActive: isNativeFastActive(),
  nodeVersion: process.version,
  results: [
    row('ACP JSON-RPC NDJSON framing & event extraction (20k lines / 4.2 MB)', acpJs, acpRs),
    row('64-char tool-alias compaction, FNV-1a hashing & dedup (50k tools)', aliasJs, aliasRs),
    row('Background task & schedule signal scanning (50k records)', bgJs, bgRs),
  ],
}, null, 2))
