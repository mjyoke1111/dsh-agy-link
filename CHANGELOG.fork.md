## v0.6.138-plus.10 (2026-12-20)

### Orchestrator Helium support + native DSH Go picker

- **Helium in Orchestrator roles (`src/common/orchestrator.ts`, `src/common/model-lineup.ts`):** Added `gemini-helium` (and `gemini-4-neon`) to the Orchestrator executor whitelist and added Helium to the default fallback model lineup, so both Web and CLI dropdowns offer Helium as an executor.
- **Native DSH Go Orchestrator panel (`src/host/dsh-go-native.ts`, `package.json`):** Added a `dshGo` manifest with an **Orchestrator** panel, an `Orch` composer capsule, and a live pair strip. The panel shows the active pair, agy default (Neon High → Hydrogen High), and source; it provides Planner/Executor model + effort dropdowns, a **Neon + Helium** preset, and **Reset default**. Both surfaces write the same `runtime-overrides.json` used by the Web console.
- **Web console phone layout (`src/client/global-css.ts`, `src/client/sections/ConsoleTabs.ts`):** Fixed the overlapping tab strip on narrow screens: the tab bar is now a 2-column grid with wrapping labels instead of being squeezed into the shared segmented-control rule; setting descriptions wrap instead of clipping.
- **Direct open from DSH Go (`src/transport/http/routes/status.ts`, `src/client/status.ts`, `src/client/index.ts`):** The local Antigravity plugin's **Open Web** button now leaves an `open-console.intent` flag; the Web client consumes it on load and opens Settings → Antigravity automatically.
- **Upstream auto-sync (`scripts/sync-upstream-version.mjs`, `.github/workflows/upstream-sync.yml`):** Rebuilt the sync workflow so a squashed fork with unrelated history is compared against its real upstream base tag: upstream changes are applied only to files the fork has not modified, while fork-modified files, tests, scripts, and workflows stay untouched; fork `package.json` (including `dshGo`) is kept and only its SemVer is bumped; the merged tree is verified before pushing `main` (no automatic release/tag). Runs every 6 hours or on manual dispatch.
- **Tests:** Added `test/host/dsh-go-native.test.ts` and a `dshGo` preservation test; updated Orchestrator role and fallback lineup expectations.

## v0.6.138-plus.8 (2026-12-15)

### ACP Schedule/Background Protection, Ponytail Reliability Audit & Rust N-API v3 Accelerator (`rust/agy-link-fast`)
- **ACP schedule-release vs. live background worker protection (`src/features/acp/{active-work,pool,protocol,run-attempt,settle,turn}.ts`, `src/features/background/schedule-parse.ts`):**
  - Eliminated double `session/cancel` + spurious `retireProcess` → `killTree` SIGTERM on normal `_agyScheduleRelease`, keeping warm ACP processes alive for follow-up turns.
  - Added multi-turn background handoff detection across `run_command` outputs (`update.content` fallback when `rawOutput.output` is empty), brain task tracking (`listActiveTasksInBrain`), and async process-table worker checks (`hasLiveWorkerChildren`) so calling `schedule(DurationSeconds=...)` while background jobs run never kills active workers.
  - Added 11 regression tests in `test/features/acp/acp-schedule-bg-protection.test.ts`.
- **Ponytail Audit reliability & leak fixes:**
  - `src/features/acp/turn.ts`: Filtered `finishScheduleRelease()` `delayMs` strictly to completed non-failed schedules so a failed long schedule never inflates wakeup delay.
  - `src/features/acp/client.ts`: Advanced NDJSON framing buffer before listener dispatch, isolated throwing session listeners, guarded `handleServerRequest` writes against closed pipes, detached `closeGracefully` timeout `'exit'` listener, and cleared stale `initPromise`/handler maps on child close.
  - `src/features/acp/active-work.ts` & `src/features/acp/pool.ts`: Added expired-session pruning (`pruneExpired`) with 512-entry cap in `ActiveWorkGuard.sessions`, and protected live-worker / active-prompt processes during capacity & account-switch evictions.
  - `src/features/acp/protocol.ts`: Capped `AcpStreamState.toolArgsByCallId` at 512 LRU entries on large multi-hundred-tool turns.
  - `src/host/active-runs.ts`: Fixed unbounded `latestGen` map growth when the oldest session remains active (LRU refresh + scan eviction).
  - `src/host/external-lease.ts`: Fixed TOCTOU stale-cache read in `removeLinkEndpoint()` by reading `.link-endpoint.json` directly instead of through `readJsonCached`, and added `ino` + `ctimeMs` validation in `src/common/fast-io.ts`.
  - `src/host/read-json-body.ts`, `src/host/mcp-bridge.ts`, `src/transport/http/routes/btw.ts`: Detached stream/socket event listeners cleanly on settlement/cleanup.
  - `src/host/bridge.mjs` & `src/common/bridge-tools.ts`: Generalized deterministic FNV-1a 32-bit tool-alias compaction/hashing so *any* mirrored MCP tool name (not just `gh_`/`ghm_`) stays within Antigravity's 64-char composed-name regex while round-tripping `/call` to the original `dshName`.
- **Rust N-API v3 hot-path crate (`rust/agy-link-fast` + `src/common/native-fast.ts`):**
  - Built fat-LTO stripped Rust N-API v3 crate (`0` clippy warnings, `6/6` Rust release tests) with 100% parity pure-TS fallback (`AGY_LINK_FORCE_JS=1`) and reproducible `scripts/bench-rust-fast.mjs` on Node `v24.24.0`:
    - ACP JSON-RPC NDJSON framing & event extraction (20k lines / 4.2 MB): **27.43 ms → 9.69 ms (2.83x faster)**
    - 64-char tool-alias compaction, FNV-1a hashing & dedup (50k tools): **46.31 ms → 21.96 ms (2.11x faster)**
    - Background task & schedule signal scanning (50k records): **23.56 ms → 9.26 ms (2.54x faster)**
  - Verified full test suite in **both** native Rust mode and `AGY_LINK_FORCE_JS=1` mode (**2,391 passed, 0 failed**).

## v0.6.138-plus.7 (2026-12-07)

### Antigravity Tool-Name Rejection Fix (`gh_` / `ghm_` Aliases) & Longer Step-Wait Budget
- **Fixed wholesale tool rejection in agy sessions ("every agent is facing `mcp__github__create_pull_request` failures"):** Antigravity composes bridged tool names as `mcp_<server>-<port>_<tool>` (~20-char prefix, e.g. `mcp_dsh-tools-34955_`) and validates the composed name against `^[a-zA-Z0-9_-]{1,64}$`. Every mirrored tool whose raw name exceeded ~44 chars — most of the GitHub write toolset (`add_reply_to_pull_request_comment`, `update_pull_request_branch`, `list_repository_collaborators`, …) — was silently dropped from every agy session with `encountered invalid tool … violates ^[a-zA-Z0-9_-]{1,64}$` in the acp logs.
- **Short advertised aliases (`src/host/bridge.mjs`):** `tools/list` now advertises `gh_…` (`mcp__github__…`) and `ghm_…` (`mcp__github-mjyoke__…`) aliases instead of raw names; the original name is kept in `_dshName`, and `tools/call` continues to address the harness-side tool by `dshName`, so aliases are a pure presentation fix. Verified worst case composed length is 56 chars (≤ 64) across the full github toolset.
- **Raised default step-wait budget:** `STEP_WAIT_MS` default 1_500 → 15_000. Under many concurrent sessions on a small VM, the harness `/tools` step binding can exceed 1.5 s, after which the bridge returned `unknown tool … (no-step-binding)` for tools that do exist.
- **Regression tests:** Added `test/host/mcp-bridge-name-alias.test.ts` — alias round-trip (`tools/call` with alias addresses original `dshName`), composed-name-length validation against agy's regex, and step-wait default assertions.
- **Note:** agy's own `mcp_manager` still races per-tool state writes across concurrent sessions sharing one account home (`failed to rename … .json.tmp … ENOENT` warnings). Warning-level and cosmetic (the winning writer persists the state); needs an upstream agy fix or per-session account homes.

## v0.6.138-plus.6 (2026-12-07)

### MCP Bridge `/tools` → `/call` TOCTOU Recovery (DSH 0.2.2 Step Handoffs)
- **Fixed spurious `{"error":"tool unavailable for this session step"}` failures during step transitions:** In DSH 0.2.2, `step/end` disposes the live `ResolvedToolSet` ~20–300 ms before the continuation step captures and resumes its replacement. When `bridge.mjs` resolved a tool via `POST /tools` just before disposal and sent `POST /call` inside that transient gap, `mcp-bridge.ts` previously collapsed `no-step-binding` into a plain `403` with no retry hint.
- **Server-side distinction & body-read race fix (`src/host/mcp-bridge.ts`):** Re-resolves `opts.resolveStep(route)` *after* `await readJsonBody(req)` to eliminate the async body-read window, and returns `reason: 'no-step-binding'` + `epoch` on `403` strictly for transient unbound steps (including `run_code` on scoped bridges), while keeping genuine step-disallowed tools and allowlist/scope denials as hard `403` responses without `reason`.
- **Client-side wait-and-retry (`src/host/bridge.mjs`):** Shares a single `STEP_WAIT_MS` deadline across `resolveToolForCall` and `POST /call`. When `POST /call` returns `403` with `reason: 'no-step-binding'`, waits on `/tools/wait`, re-verifies the tool against the newly bound step via `POST /tools`, and retries `POST /call` only if still admitted (never retrying genuine permission denials or narrowed step removals).
- **Regression tests:** Added 3 tests in `test/host/mcp-bridge-replay-lease.test.ts` covering `/call` reason differentiation, `/tools` → `/call` TOCTOU recovery with single execution, narrowed-toolset fail-fast, and timeout reporting.

## v0.6.138-plus.5 (2026-12-06)

### MCP Bridge Teardown Crash Fix (`noteToolsChanged`)
- **Fixed `Cannot read properties of null (reading 'noteToolsChanged')` during bridge teardown:** Replaced the unsafe `bridgeState.bridge!.noteToolsChanged()` non-null assertion inside the deferred `enterBridgeStep` callback (`src/host/services.ts:205`) with optional chaining (`bridgeState.bridge?.noteToolsChanged()`).
- **Defense-in-depth in `BridgeSteps` (`src/host/bridge-steps.ts`):** Guarded advisory `onChange` notifications inside `release()` and `bind()` with `try { onChange?.() } catch {}` so a notification failure during `withBridgeStep`'s `finally { lease?.close() }` cleanup or `AbortSignal` handling can never abort a completed or closing agent step.
- **Regression tests:** Added unit tests in `test/host/services.test.ts` and `test/host/mcp-bridge-tools-changed.test.ts` reproducing mid-step bridge teardown before `lease.resume()`/`lease.close()` and verifying clean recovery.

## v0.6.138-plus.4 (2026-12-06)

### Antigravity Internal Subagent Restart Recovery & Auto-Resume Framing
- **Race-free interrupted subagent persistence (`SessionBinding.interruptedSubagents`):** `SubagentTracker.activeSubagents()` snapshots running non-terminal `invoke_subagent` workers (`conversationId`, `role`, `typeName`, `lastAction`) before `stop()` marks them stopped, and both ACP (`run-attempt.ts` / `settle.ts`) and CLI (`attempt.ts` / `attempt-outcome.ts`) persist them via `finalizeAttempt` on abort/timeout and clear them on clean completion.
- **SIGKILL / hard-crash fallback (`src/provider/subagent-recovery.ts`):** When resuming after a crash where `finalizeAttempt` never ran, `scanAliveSubagentsOnDisk()` inspects `<brainDir>/.system_generated/subagents/*.json` for subagents left in `SUBAGENT_STATE_ALIVE` and merges them with persisted records.
- **Auto-resume continuation framing (`src/provider/prompt.ts` & `src/features/acp/rebuild.ts`):** Detects `dsh-auto-resume` continuations (`source.autoResume` / `dsh-auto-resume:` `rpcId`) and uses a continuation-aware banner instead of the "do not continue" human-abort banner, while surfacing the exact interrupted subagent list across both warm resumes and rebuilt ACP sessions.

## v0.6.138-plus.3 (2026-12-06)

### Performance Overhaul & -57% Codebase Slimming
- **Codebase slimmed by 57.1% with zero functional regressions:** `src/` reduced from **92,561 → 39,746 total lines** (**-52,815 lines / -57.1%**; pure code **73,648 → 35,962**, **-51.2%**) across 460 modules while keeping `tsc --noEmit`, `lint:arch` (0 cycles, 0 violations), `lint:budget` (0 legacy ratchets), and all 2,354 tests green.
- **Zero-dependency `src/common/fast-io.ts` caching & incremental IO layer:** Added `statSafe`, `readHeadBytes`, `readTailDelta`, `readTextCached`, `readJsonCached`, and `memoByStat` with bounded LRU caches and reproducible `scripts/bench-hotpaths.mjs`.
- **159x faster warm Swarm scans (`src/host/commands/swarm-status.ts`):** 512B/4KB head-peek skips full reads of non-swarm transcripts on cold scans (**54.33 ms → 6.15 ms**, **8.8x faster**), and stat-validated worker/coordinator/dir caching cuts warm scans from **22.51 ms → 0.141 ms** (**159.6x faster**).
- **227x faster subagent polling & 61x faster active-work log checks (`src/features/{subagent,background,acp}/*`):** Replaced full-file `readFileSync` loops with UTF-8-safe `readTailDelta` byte-offset streaming (**8,587.7 ms → 37.7 ms** on 500 polls of a 10 MB log; `active-work.ts` **799.8 ms → 13.0 ms**), plus O(N) cursor NDJSON framing in `acp/client.ts`.
- **24.7x faster warm Ecosystem scans (`src/features/ecosystem/inventory.ts`):** Stat-validated snapshot caching cuts warm `inspectEcosystem` latency from **1.009 ms → 0.042 ms** (**0.155 ms** avg including cold).
- **Faster Provider, Account Store, HTTP Router & Process Streaming:**
  - Non-generator `EventMapper` fast-paths + O(log N) binary-search `elideMiddle` + O(1) `ChunkQueue` (**6.87 ms → 2.65 ms**, **2.6x faster**).
  - Stat-validated `PoolStore.load()` cache (**9.86 ms → 4.32 ms**, **2.3x–6.6x faster** with full mutation isolation).
  - O(1) `Map` exact-route lookup in `src/transport/http/router.ts` and O(N) cursor line framing in `src/runtime/agy/process.ts`.
- **34.7% smaller `dist/client.js` bundle:** Compact positional key-table packing across all 12 client locales (`5,817 → 518` lines, 100% key & placeholder parity) + client bundle whitespace minification cuts `dist/client.js` from **1.13 MB → 736.8 KB** (**219 KB gzip**).

# Fork Changelog (`mjyoke1111/dsh-agy-link`)

This maintained fork tracks [`amlyczz/dsh-agy-link`](https://github.com/amlyczz/dsh-agy-link) automatically while adding production workflow, swarm observability, and mobile ergonomics features.

## Versioning Policy

Releases strictly follow **SemVer 2.0.0** in the form:

```text
<upstream-semver>-plus.<rev>   (e.g. 0.6.138-plus.1)
```

- **`<upstream-semver>`** matches the exact upstream `amlyczz/dsh-agy-link` release merged into `main`.
- **`-plus.<rev>`** increments monotonically (`1, 2, 3, ...`) for fork-specific enhancements on the same upstream base and resets to `1` whenever upstream ships a new version.
- Every GitHub Release (`v<upstream>-plus.<rev>`) is built and gated by the full verification suite (`tsc --noEmit`, `lint:arch`, `lint:budget`, `tsdown`, `test:coverage`) and ships with a prebuilt `.tgz` package and `SHA256SUMS.txt`.

For upstream release history, see [`CHANGELOG.md`](./CHANGELOG.md).

---

## `0.6.138-plus.2` (2026-12-06) — English-First UX, Retina Assets, Swarm v2 & Open-Source Polish

### Added
- **Swarm Dashboard v2 (`src/host/commands/swarm-status.ts`)**:
  - Exported structured `collectSwarmSnapshots()` helper with typed counts (`working`, `waiting`, `done`, `idle`, `finished`).
  - Added header status summary counters (`Workers (3: 1 working · 1 done · 1 finished):`), `--all` multi-swarm view, and `--json` structured output across `/aswarm status`, `/aswarm board`, and `/agy swarm`.
- **Read-Only Swarm HTTP Endpoint (`GET /plugins/agy-link/swarm`)**:
  - Added `src/transport/http/routes/swarm.ts` wired into `src/transport/http/router.ts` supporting `?mode=status|board` and `?minutes=<n>` with full router auth protection and 6 new HTTP contract tests.
- **English 2x Retina UI Showcase Assets (`docs/assets/*.png`)**:
  - Replaced all 8 Chinese screenshots (`console.png`, `models-orchestrator.png`, `settings.png`, `runtime-ecosystem.png`, `model-picker.png`, `btw-dock.png`, `token-usage.png`, `context-metering.png`) with crisp 2x dark-mode English UI visuals and added `docs/assets/swarm-dashboard.png`.
- **Open-Source Community & Attribution Scaffolding**:
  - Added `CREDITS.md` (full MIT provenance and contributor attribution to `@amlyczz` / `amlyczz/dsh-agy-link`), `CONTRIBUTING.md`, `SECURITY.md`, English `AGENTS.md`, YAML issue templates, and an English PR checklist template.
  - Added evergreen `dsh-agy-link-latest.tgz` release asset alongside versioned tarballs so `/releases/latest/download/dsh-agy-link-latest.tgz` never breaks across releases.

### Changed
- **End-to-End English-First Runtime Copy**:
  - Converted hardcoded Chinese live status/thinking strings, background notices, orchestration UI panels, host command replies, image CLI copy, quota failover notices, and OAuth callback HTML across `src/features/subagent/`, `src/features/background/`, `src/features/acp/`, `src/client/orchestration/`, `src/host/`, `src/provider/`, and `src/cli/image.ts` to crisp English (preserving backward-compatible parsing for legacy logs and all 12 live UI/command locales).

### Fixed
- **EventMapper background-task filter (`src/provider/mapper/event-mapper.ts`)**: Matches both new English `[Background task · ` and legacy `[后台任务 · ` prefixes so detached task logs never leak into reasoning blocks.
- **Upstream-sync safety (`scripts/sync-upstream-version.mjs`, `.github/workflows/upstream-sync.yml`, `release.yml`)**: Preserves current fork revision against same-version upstream updates, preserves `package.json.files` fork docs (`CHANGELOG.fork.md`, `CREDITS.md`, `SECURITY.md`), preserves English `README.md` & `docs/assets/*.png`, and verifies tag-vs-`package.json` version parity before publishing.

---

## `0.6.138-plus.1` (2026-12-06) — Based on upstream `0.6.138`

### Added
- **Read-only, non-interrupting Swarm Dashboard (`/aswarm status`, `/aswarm board`, `/agy swarm`)**:
  - New `src/host/commands/swarm-status.ts` inspects Antigravity's on-disk brain transcripts (`transcript.jsonl` + `transcript_full.jsonl`) directly without issuing an ACP turn or triggering `session/cancel (kill_background_tasks=true)`.
  - Displays swarm title (`swarm(action="title")`), per-worker roster names (`@worker`), lifecycle badges (`WORKING`, `WAITING`, `DONE (waiting)`, `IDLE`, `FINISHED`), step counts, last active age, `update_steps` progress, live tool activity, and chronological board posts (`post_message`).
  - Mobile-friendly plain-text layout (no wide Markdown tables) and configurable lookback window (`/aswarm status [minutes]`, `/aswarm board [minutes]`, `/agy swarm [status|board] [minutes]`).
- **Mobile-friendly inline `/atw` delivery (`btwInline` + `--inline` / `--card`)**:
  - Added boolean config key `btwInline` (default `false` so desktop Web keeps its floating dock unchanged), wired through `PluginConfig`, `DSH_AGY_BTW_INLINE`, `POST /plugins/agy-link/config`, `GET /plugins/agy-link/status`, Settings UI toggle, all 12 client locales, and `docs/CONFIGURATION.md`.
  - Added per-invocation `--inline` and `--card` flags to `/atw` so users can override the configured mode on any individual query.
- **12-Language Unified Live Localization (`commandLocale`)**:
  - Added full UI dictionaries, plugin metadata (`locale/*.json`), and localized slash-command descriptions/hints/help across **12 languages**: `en`, `zh`, `es`, `pt-BR`, `ja`, `ko`, `fr`, `de`, `ru`, `hi`, `bn`, `ar` (default `auto` follows system locale and defaults cleanly to English).
  - Selecting a language in **Settings → Antigravity → Runtime** (or `POST /plugins/agy-link/config`) updates **both** the React/DOM plugin UI and live backend slash-command registrations (`/atw`, `/tsl`, and all 12 `/a*` commands via `createLocalizedCommandsController`) immediately with zero restart, while keeping all command names and CLI flags exact and untranslated.
- **Automated Upstream Sync & Release Pipeline**:
  - Added `.github/workflows/upstream-sync.yml` (runs every 6 hours + manual trigger) to fetch `amlyczz/dsh-agy-link`, auto-sync `<upstream>-plus.1` SemVer via `scripts/sync-upstream-version.mjs`, verify all gates, and publish verified GitHub Releases with prebuilt `.tgz` tarballs and `SHA256SUMS.txt` (falling back to a conflict tracking issue if upstream changes collide).
  - Added `.github/workflows/release.yml` for tag-driven verified tarball releases.

### Fixed
- **Live active provider detection for `/a*` slash commands (`src/host/agy-slash-commands.ts`)**:
  - `validateAgyProvider` now resolves `agent.model?.current?.()?.provider ?? agent.options?.provider` instead of relying only on stale session-creation `options.provider`.
  - Fixes `/aswarm`, `/aplan`, `/aboost`, `/agrill`, `/aschedule`, `/abrowser`, `/ateamwork`, and `/acmd` falsely failing after mid-session model switches into Antigravity, while accurately rejecting them if switched away to a non-Antigravity model.

### Tests
- Added `test/host/swarm-status.test.ts` covering coordinator metadata, worker roster parsing, badge transitions, board mode, time windowing, and `/agy swarm` command dispatch.
- Added `test/common/command-locales.test.ts` verifying all 12 locales (key parity, `{placeholder}` parity, CLI-flag preservation, live command re-registration, and live client locale override).
- Added `test/common/sync-upstream-version.test.ts` covering `<upstream>-plus.<rev>` SemVer progression.
- Extended `test/integration/agy-slash-commands.test.ts`, `test/features/btw/btw.test.ts`, `test/transport/http-contract-config-routes.test.ts`, and `test/client/console-tabs.test.ts`.
