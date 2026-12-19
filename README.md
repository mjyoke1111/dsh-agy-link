<h1 align="center">🛰️ dsh-agy-link <kbd>Plus Edition</kbd></h1>

<p align="center">
  <b>DeepSeek Harness × Google Antigravity</b> — Enhanced, Auto-Synced Distribution of <a href="https://github.com/amlyczz/dsh-agy-link"><code>amlyczz/dsh-agy-link</code></a>
</p>

<p align="center">
  <a href="https://github.com/mjyoke1111/dsh-agy-link/releases"><img src="https://img.shields.io/github/v/release/mjyoke1111/dsh-agy-link?include_prereleases&label=release&color=2563eb" alt="Release"/></a>
  <a href="https://github.com/mjyoke1111/dsh-agy-link/actions/workflows/ci.yml"><img src="https://github.com/mjyoke1111/dsh-agy-link/actions/workflows/ci.yml/badge.svg" alt="CI"/></a>
  <a href="https://github.com/mjyoke1111/dsh-agy-link/actions/workflows/upstream-sync.yml"><img src="https://github.com/mjyoke1111/dsh-agy-link/actions/workflows/upstream-sync.yml/badge.svg" alt="Upstream Auto-Sync"/></a>
  <img src="https://img.shields.io/badge/upstream-amlyczz%2Fdsh--agy--link-0f766e" alt="Upstream"/>
  <img src="https://img.shields.io/badge/license-MIT-lightgrey" alt="MIT"/>
  <img src="https://img.shields.io/badge/node-%3E%3D24-green" alt="Node >=24"/>
  <a href="https://github.com/mjyoke1111/dsh-agy-link/releases"><img src="https://img.shields.io/github/downloads/mjyoke1111/dsh-agy-link/total?style=for-the-badge&color=22C55E&label=Total%20Downloads" alt="Total Downloads"></a>
  <a href="https://github.com/mjyoke1111/dsh-agy-link/stargazers"><img src="https://img.shields.io/github/stars/mjyoke1111/dsh-agy-link?style=for-the-badge&color=FBBF24&label=Stars" alt="GitHub Stars"></a>
  <a href="https://github.com/mjyoke1111/dsh-agy-link/network/members"><img src="https://img.shields.io/github/forks/mjyoke1111/dsh-agy-link?style=for-the-badge&color=38BDF8&label=Forks" alt="GitHub Forks"></a>
  <a href="https://github.com/mjyoke1111/dsh-agy-link#readme"><img src="https://img.shields.io/badge/Live%20Site-Visit-8B5CF6?style=for-the-badge" alt="Live Site"></a>
  <a href="https://buymeacoffee.com/mjyoke1111"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-Support-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=071222&labelColor=0B192E" alt="Buy Me a Coffee"></a>
</p>

<p align="center">
  <a href="#-whats-added-in-this-edition">Added Features</a> ·
  <a href="#-install-prebuilt-release">Quick Install</a> ·
  <a href="#-versioning--upstream-sync">Versioning &amp; Sync</a> ·
  <a href="./CHANGELOG.fork.md">Fork Changelog</a> ·
  <a href="./CREDITS.md">Credits</a> ·
  <a href="./CONTRIBUTING.md">Contributing</a> ·
  <a href="./SECURITY.md">Security</a> ·
  <a href="./docs/README.zh.md">中文文档</a> ·
  <a href="./docs/CONFIGURATION.md">Configuration</a>
</p>

---

## ✨ What's Added in This Edition

This repository continuously tracks [**`amlyczz/dsh-agy-link`**](https://github.com/amlyczz/dsh-agy-link) via automated CI sync — every upstream fix, model update, and quota improvement is picked up automatically — while adding production enhancements tailored for **live Antigravity swarms, mid-session model switching, and DSH Go mobile workflows**:

| Enhancement | Highlights |
| --- | --- |
| 🐝 **Non-Interrupting Swarm Dashboard** | Read-only `/aswarm status [minutes]`, `/aswarm board [minutes]`, and `/agy swarm [status|board] [minutes]` inspect Antigravity's on-disk brain transcripts directly — **zero ACP turns, zero `session/cancel` interruption** of running swarms. Shows swarm title, worker roster names (`@worker`), `WORKING` / `WAITING` / `DONE (waiting)` / `IDLE` / `FINISHED` badges, `update_steps` progress, live tool actions, and chronological board posts in a mobile-friendly plain-text layout. |
| 🔀 **Live Active Provider Guard for `/a*` Shortcuts** | Fixes `validateAgyProvider` to inspect the session's live active model provider (`agent.model.current().provider`) before falling back to startup `options.provider`. Switching a session mid-flight into Antigravity now works seamlessly with `/aswarm`, `/aplan`, `/aboost`, `/agrill`, `/aschedule`, `/abrowser`, `/ateamwork`, and `/acmd`. |
| 📱 **Mobile-Friendly Inline `/atw` Mode (`btwInline`)** | Opt-in `btwInline: true` (`DSH_AGY_BTW_INLINE=1`, Settings toggle across all 12 locales) prints `/atw` side answers directly in command output so **DSH Go native mobile** users see answers cleanly without losing desktop Web's floating dock (default `false`). Supports per-call `/atw --inline <q>` and `/atw --card <q>` overrides. |
| 🌍 **12-Language Unified Live Localization** | One `commandLocale` picker in the Antigravity plugin menu (`Auto (System / English)`, English, 中文, Español, Português (BR), 日本語, 한국어, Français, Deutsch, Русский, हिन्दी, বাংলা, العربية) updates **both** the entire plugin console UI **and** all 14 slash-command descriptions, hints, and help output **live with zero restart** — while keeping every command name and CLI flag exact and untranslated. Defaults cleanly to English on English/C/POSIX hosts. |
| ⚡ **Rust N-API v3 Hot-Path Accelerator & ACP Lifecycle Hardening** | Optional `rust/agy-link-fast` (fat LTO, zero-copy `Buffer` SIMD) accelerates ACP JSON-RPC NDJSON framing & event extraction (**2.83x**, 27.43 ms → 9.69 ms / 20k lines), 64-char tool-alias compaction & FNV-1a hashing (**2.11x**, 46.31 ms → 21.96 ms / 50k tools), and background task/schedule signal scanning (**2.54x**, 23.56 ms → 9.26 ms / 50k records) with 100% parity pure-TS fallback (`AGY_LINK_FORCE_JS=1`), alongside schedule/background-worker cancel protection and bounded LRU/listener hygiene across ACP, bridge, and lease hot paths. |
| 🔄 **Automated Upstream Sync & Verified Releases** | Scheduled GitHub Actions workflow syncs `amlyczz/dsh-agy-link` every 6 hours, enforces `tsc --noEmit`, `lint:arch`, `lint:budget`, `tsdown`, and full `test:coverage` gates, and publishes versioned releases with prebuilt `.tgz` packages and `SHA256SUMS.txt`. |

### Live Swarm Dashboard (`/aswarm status` · `/aswarm board` · `GET /plugins/agy-link/swarm`)

<p align="center">
  <img src="./docs/assets/swarm-dashboard.png" alt="Non-interrupting read-only Antigravity Swarm Dashboard (/aswarm status & /aswarm board)" width="760" />
</p>

### Live `/aswarm status` Output Example

```text
Swarm: Release Pipeline Refactor

Workers (3):
• @tv-experience [WORKING · 175 steps · 10s ago]
  Steps: 1/3 done · Rebuild TV bundle
  Now: Running: Rebuild TV bundle
• @verifier [DONE (waiting) · 156 steps · 40s ago]
  Post: [done] All 42 integration tests green.
• @server-sync [FINISHED · 84 steps · 5m ago]
  Last: Editing sync.ts

Board (2 posts, latest 2):
• [09:41] coordinator: Kickoff: @tv-experience and @verifier please begin.
• [09:56] @verifier: [done] All 42 integration tests green.
```

---

## 📦 Install (Prebuilt Release)

Each release attaches a prebuilt `dsh-agy-link-<version>.tgz` (with compiled `dist/` included — no local TypeScript build required):

```bash
# Option 1: Install a verified release tarball directly (fastest, works on mobile/low-RAM hosts)
npm install https://github.com/mjyoke1111/dsh-agy-link/releases/latest/download/dsh-agy-link-latest.tgz

# Option 2: Install directly from GitHub
npm install https://github.com/mjyoke1111/dsh-agy-link/releases/download/v0.6.138-plus.3/dsh-agy-link-0.6.138-plus.2.tgz
```

Optional mobile inline `/atw` setup in `cordis.patch.yml` (or via Settings → Antigravity → Runtime):

```yaml
agy-link:
  commandLocale: auto      # auto (system / English default) | en | zh | es | pt-BR | ja | ko | fr | de | ru | hi | bn | ar
  btwInline: true          # or env: DSH_AGY_BTW_INLINE=1
  backgroundWakeup: true   # recommended for detached /aswarm workers
```

---

## 🏷️ Versioning & Upstream Sync

| Version Format | Meaning | Example |
| --- | --- | --- |
| `<upstream>-plus.1` | Verified sync matching upstream `amlyczz/dsh-agy-link` release `<upstream>` | `0.6.138-plus.1` |
| `<upstream>-plus.<N>` | Fork enhancement release on top of the same upstream base | `0.6.138-plus.2` |

- **Automatic pickup:** [`.github/workflows/upstream-sync.yml`](./.github/workflows/upstream-sync.yml) checks upstream every 6 hours (or on manual dispatch), applies upstream changes only to files the fork has not modified (fork-modified files, tests, scripts, and workflows stay untouched), updates SemVer via `scripts/sync-upstream-version.mjs`, runs the full test suite, and pushes to `main` only if every gate passes. Releases are not created automatically.
- **Full upstream documentation** follows below. Original project & architecture by [**@amlyczz**](https://github.com/amlyczz/dsh-agy-link) and upstream contributors (MIT License) — see [**`CREDITS.md`**](./CREDITS.md) for full attribution.

---


Bring **Google Antigravity models into DeepSeek Harness (DSH)** through the official, unmodified `agy` CLI: streaming, thinking, rich native tool cards, Generative UI embeds, 1M physical context metering, in-GUI OAuth login, per-family multi-account pooling with automatic failover, CLI-first multi-bucket quota tracking (5h rolling + 7d weekly + Argon weekly), in-chat and CLI image generation, and multi-account ecosystem sync.

<p align="center">
  <img src="./docs/assets/console.png" alt="Antigravity 4-tab console — multi-account pool and multi-bucket quota bars" width="760" />
</p>
<p align="center">
  <img src="./docs/assets/model-picker.png" alt="Antigravity (agy 1.5.16) model list in the DSH model picker" width="240" />
  &nbsp;&nbsp;
  <img src="./docs/assets/models-orchestrator.png" alt="Models & Orchestrator Planner/Executor settings tab" width="520" />
</p>
<p align="center">
  <img src="./docs/assets/settings.png" alt="Features & UI tab: /tsl, image generation, /atw side questions, and /a* quick commands" width="380" />
  &nbsp;&nbsp;
  <img src="./docs/assets/runtime-ecosystem.png" alt="Runtime & Ecosystem tab: ACP process stats, reverse MCP bridge, and ecosystem sync" width="380" />
</p>
<p align="center">
  <img src="./docs/assets/btw-dock.png" alt="/atw streaming read-only side-question dock card above the composer" width="540" />
</p>
<p align="center">
  <img src="./docs/assets/token-usage.png" alt="Native context cache and token usage breakdown" width="330" />
  &nbsp;&nbsp;
  <img src="./docs/assets/context-metering.png" alt="1M physical context metering breakdown" width="310" />
</p>

---

## ✨ Features

| | |
| --- | --- |
| 🤖 **Antigravity models, 4-tab console & Orchestrator** | Syncs the current lineup (including `Gemini Helium`, `Gemini 4 Carbon`, and `Orchestrator` roles), tick-list allow-list (`selectedModels`), `poolWideCatalog` routing, `--effort` refusal learning, and Planner/Executor overrides across the 4-tab console — plus a native **DSH Go Orchestrator panel** with Planner/Executor dropdowns, `Orch` capsule, and live pair strip. |
| 🔁 **Per-family multi-account pool** | Independent active pins and cooldowns across `Gemini`, `Argon`, `Claude`, and `GPT-OSS`; sequential drain or round-robin with quota-expiry-first rotation, per-account isolated HOME + proxy, and Windows identity-leased slots (#199 freshness guard). |
| 📊 **CLI-first quota console & busy deferral** | Prefers `agy -p /usage` (`quotaViaCli: true`) with official summary fallback; tracks 5h rolling, 7d weekly, and Argon weekly buckets, auto-defers background refreshes while turns are active, and drives host-backed `WarmupStatusBar`. |
| 🛡️ **4 permission modes, sandbox & ACP default** | `permissionMode` supports `skip`, `auto`, `accept-edits`, and `plan` (`/aplan` enforces one-shot read-only); defaults to persistent `agy acp` stdio pool (reused for `isAux` calls with ephemeral `session/close` and pre-stream `cli` fallback) and a session-owned route for MCP-enabled turns. |
| 🃏 **Extended tool cards & Generative UI** | Native Terminal/Diff/Read/Search/MCP cards (unwrapping `alwaysLoad` bridge names) plus dedicated cards for `swarm`, `run_workflow`, `schedule`, `manage_task`, subagent lifecycle, `image-generator`, and DevTools; results lose agy's status envelope, MCP `CallToolResult` payloads are decoded (inline images included); renders `<agent-embed>` HTML widgets inside strict-CSP sandboxed `<iframe>`s. |
| 🧭 **Orchestrator page (right sidebar)** | A dedicated “Orchestration” page plus a header entry: seat cards (planner / executor with model, call count, latest context), the planner's plan rendered as Markdown, `update_steps` checklist, subagents and background tasks, a seat-coloured tool flow, and this turn's tokens against the real context window. Every tool card carries its seat badge, so one turn no longer looks like a single model working. |
| 🎬 **Multimodal inputs & inline playback** | Stages images plus PDF, audio, and video attachments (up to `mediaMaxFileBytes` 20 MiB default via `--add-dir`), with fullscreen image lightbox (with Copy Image), video preview, inline `<audio>` player, Mermaid diagrams, decision chips, and compaction cards. |
| 🔐 **In-GUI OAuth & token import** | Zero-paste browser PKCE OAuth (`127.0.0.1:51121`) with manual code/URL fallback plus direct `refresh_token`/JSON import; jitter-safe `NETWORK` vs `AUTH` classification and `TOS_VIOLATION` circuit breaker. |
| 🗣 **`/tsl` translation & `/atw` side questions** | `/tsl` renders native DSH Gemini translation cards under replies; `/atw` (formerly `/agy-btw`, #197) streams read-only side questions, tool calls, and follow-up threads in a dismissible composer dock card without altering main history. |
| 🎨 **Image generation (`agy_image` / CLI)** | Exposed via the `agy_image` DSH tool (`imageTool: true`), `/agy image` (`/agy img`) slash command, `image-generator` preview cards, and headless `dsh-agy-image` CLI — all sharing `ImageService` and account failover. |
| ⚡ **Full `/a*` slash command suite & ecosystem sync** | Direct conversation commands (`/aplan`, `/agoal`, `/agrill`, `/aboost`, `/aswarm`, `/ateamwork`, `/aschedule`, `/abrowser`, `/acmd` with ACP `available_commands_update` inspection & index-0 slash preservation) plus meta actions (`/acompact`, `/afork`, `/alearn`) and credential-free ecosystem sync. |
| 🌐 **12-language live UI & slash commands** | Unified live localization across `en`, `zh`, `es`, `pt-BR`, `ja`, `ko`, `fr`, `de`, `ru`, `hi`, `bn`, and `ar` (both UI and all 14 slash commands), responsive `< 680px` mobile drawer, and opt-out `showHeaderBadge` / `showTranslateAction` controls. |

## 📋 Requirements

| Requirement | Verify |
| --- | --- |
| DSH | `dsh --version` |
| Node.js ≥ 24 | `node --version` |
| Google Antigravity CLI (≥ 1.5) | `agy --version` (install: https://antigravity.google/docs/cli/install) |
| Google connectivity | proxy/VPN/TUN where required |

Where Google is unreachable directly, enable system proxy/TUN before starting DSH, or set a per-account proxy in the Antigravity panel.

## 🚀 Quick start

```bash
# Install Plus Edition (prebuilt tarball) into the web profile
npm --prefix ~/.dsh/profiles/web install https://github.com/mjyoke1111/dsh-agy-link/releases/latest/download/dsh-agy-link-latest.tgz

# Start DSH Web
dsh web

# In the chat input:
/agy status              # binary, version, transport, sandbox, pool and catalog status
/agy auth                # sign the primary account in
/agy pool                # list account IDs and per-family quota/active pins
/agy auth <account-id>   # reauthenticate an existing secondary account (also accepts full alias or email)
/agy auth-status         # check the final login result within 30 seconds
```

Add more accounts from the **AGY (n)** badge in the header (browser login or token import), then pick an Antigravity model in `/model`.

## 🗣 Plain-language translation (`/tsl`)

```bash
/tsl                       # translate the last completed turn
/tsl 3                     # translate turn 3
/tsl --full                # include intermediate narration
/tsl --text <any text>     # translate text only (no card)
/tsl --model <id> --effort low|medium|high
/tsl --print               # echo the translation in the command output
/tsl auto on|off|status    # per-session auto mode
```

- A native DSH card is rendered under the translated reply and survives reloads without entering model-visible history.
- **Replace mode**: set Settings → “Translation display” to *Replace* (`translateDisplay: replace`) and the translation is shown in the reply's place, with a footer switch back to the original. Display only — the session and the model's context keep the original text.
- Each DSH session gets its own translation conversation (`<sessionKey>#tsl`); the persona is sent once.
- The per-reply “translate” button translates the **message you clicked**, not the turn's last answer.
- Default effort is **`low`** (measured on real agy: `low` ≈ 12s, `medium` ≈ 33s, `high` ≈ 45s for a 964-char reply; configurable in Settings next to the auto-translate toggle).

## 🎨 Image generation (`agy_image` + `/agy image` + `dsh-agy-image`)

agy ships built-in image generation (`generate_image` / `image-generator`). The plugin exposes it across three entry points — the **`agy_image`** DSH tool (enabled by default via `imageTool: true` so any model can invoke it), the **`/agy image`** (`/agy img`) slash command, and the **`dsh-agy-image`** CLI — all reusing `ImageService` and the real `AgyAdapter` (`purpose:'image'`). Unconfigured, the auto target is `gemini-4-hydrogen` (the retired `gemini-3.8-flash` is reached only through a discovered catalog from an agy build older than 2026-11-30), with balanced `imageEffort: 'medium'` by default. There is **no HTTP endpoint**.

```bash
# In-chat slash command
/agy image "a shiba in sunglasses, flat illustration" -a 16:9 -n shiba
/agy img "change the background to night" -i ./day.png

# Headless CLI
dsh-agy-image -p "a shiba in sunglasses, flat illustration" -a 16:9 -o ./dog.jpg
dsh-agy-image -p "change the background to night" -i ./day.png -n night_scene --json
```

- Parameters passed verbatim to the tool: `Prompt`, `ImageName`, `AspectRatio` (14 ratios), `ImagePaths`.
- Strict validation before success: the artifact must exist, pass magic-byte sniffing (PNG/JPEG/WebP/GIF/BMP), parse its dimensions, stay under `imageMaxBytes` (20 MiB default), and match the requested aspect ratio within 3%.
- `--json` returns `{ok, path, mime, width, height, aspectRatio, bytes, model, effort, durationMs, attempts, accountId?, conversationId?}`; failures carry a stable `code` (`BAD_PARAMS`, `IMAGE_NOT_FOUND`, `IMAGE_INVALID`, `IMAGE_ASPECT_MISMATCH`, `IMAGE_REGION_UNSUPPORTED`, `NO_ACCOUNT`, `TIMEOUT`, …).
- Exit codes: `0` ok · `2` usage · `3` agy missing · `4` generation failed · `5` validation failed · `6` account/region unavailable.
- The image model produces aspect ratios rather than arbitrary pixel dimensions (e.g., 1:1 → 1024×1024, 16:9 → 1376×768). Region refusals (`User location is not supported`) rotate to the next eligible account on retry.

## 🧩 Ecosystem sync & `/agy` command bridges

- **Multi-account customization sync**: Settings → Antigravity shows a collapsible **Ecosystem** summary (`plugins`, `mcp`, `agents`, `skills`, `rules`), lets you toggle plugins or select a default `--agent`, and mirrors an explicit allowlist into isolated pool accounts (`syncAccountCustomizations: true`) while excluding `.env`, OAuth tokens, private keys, logs, and keychains.
- **Slash & runtime commands**:
  - Execution & transport: `/agy mode <skip|auto|plan|accept-edits>`, `/agy sandbox [on|off]`, `/agy transport [cli|acp|status]`, `/agy agent [name|off]`, `/agy settings [show|<json-or-path>|clear]`, `/agy effort <low|medium|high|xhigh|max|default>`
  - Ecosystem: `/agy plugins [list|enable <id>|disable <id>]`, `/agy mcp`, `/agy skills`, `/agy agents [list|use <name>|off]`, `/agy sync-ecosystem`
  - Session & workflow bridges: `/agy goal [status|set|edit|pause|resume|complete|clear]`, `/agy session [info|clear]`, `/agy btw <question>`, `/agy fork [list|restore <id>|<prompt>]`, `/agy grill [topic]` (`/agy grill-me`), `/agy learn [--apply] [focus]`, `/agy compact [focus]`, `/agy doctor`
  - Top-level `a`-prefix commands (direct conversation turns, `images: true`, no confirmation modal): `/aplan [task]` (one-shot read-only `--mode plan`), `/agoal <objective|status|...>`, `/agrill [topic]`, `/aboost [task]`, `/aswarm <task>`, `/ateamwork <task>`, `/aschedule <task>`, `/abrowser <task>`, `/acmd </cmd|list>`
  - Side-channel & meta commands: `/atw <question>` (streaming read-only dock), `/tsl`, `/acompact [focus]`, `/afork [...]`, `/alearn [--apply] [focus]`

## 🔌 External credential lease API

On Windows every `agy.exe` reads one Credential Manager entry, `gemini:antigravity`; HOME/USERPROFILE only move conversation storage, not identity. The plugin coordinates that slot for its own runs, but a process that **launches the official `agy` itself** (for example a long-job runner that must survive a DSH restart) cannot see the plugin's in-memory counters: the slot may be swapped under it, and it can never run as a pool secondary. The lease API lets such a process join the same coordination — account selection, slot handling and failure settlement reuse the plugin's own code.

**Two kinds of lease** (same rule as the provider / ACP / warmup / quota paths):
- **Isolated secondary account on agy >= 1.5**: the Windows slot is **not** taken (`slot: false`). The returned `env` carries `SSH_CONNECTION`, so agy reads only that account's own token file and runs lock-free beside other accounts. Before granting, the plugin brings that token file into the CLI safety window (the same code as the CLI quota read: agy started with a dying token can fall back to interactive browser login). An unknown agy version is probed first; a failed probe falls back to taking the slot, which is safe on every version.
- **Primary account, or an isolated account on agy < 1.5**: the lease holds the slot (`slot: true`; same-account fast path / identity switch as usual).

**Discovery**: once the web port is known the plugin atomically writes `<pool dir>/.link-endpoint.json` (the directory holding `pool.json`: `~/.dsh/agy-accounts`, or `$DSH_STATE_DIR/agy-accounts`): `{"url":"http://127.0.0.1:<port>/plugins/agy-link","pid":<pid>,"startedAt":<epoch ms>,"token":"<64 hex chars>"}`, mode `0600` (on POSIX the owner and mode are checked after the write; if they are wrong the file is removed and the API stays unreachable; on Windows it inherits the pool directory's ACL). The token is new on every plugin start. On unload the file is removed only if it still names this process.

**Auth**: every `/lease*` request must carry `Authorization: Bearer <token>`, taken from the same read of `.link-endpoint.json`; a missing or wrong token is `401 unauthorized`, decided before the origin and method checks. Without the discovery file nobody can lease. JSON in and out; every error is `{ "ok": false, "code": "...", "error": "..." }`. Browser requests with a non-loopback `Origin` get `403 cross_origin`.

| Endpoint | Body | Success | Errors |
| --- | --- | --- | --- |
| `POST /lease/acquire` | `holder` (required, ≤200 chars), `model?`, `accountId?` / `accountDir?` (**pin** the account: a continuation must return to the account that owns its conversation), `ttlMs?` (default 120000, clamped 15000–600000), `waitMs?` (slot wait; default as one-shot: `dispatchTimeoutMinutes × 60000`, else 60000; max 1 h) | `{ ok, leaseId, ttlMs, expiresAt, slot, env, account: { id, email, alias, primary, isolated, home, proxyUrl } }` | `400 invalid_json/invalid_request` · `404 account_not_found` · `409 account_unavailable` (pinned account disabled / needs re-login / slot refused / token not refreshable into the safety window) · `503 no_account` (with `retryAfterMs` when known) · `504 slot_timeout` · `502 slot_error` (e.g. the primary identity could not be verified online; retryable) |
| `POST /lease/renew` | `leaseId`, `ttlMs?` | `{ ok, expiresAt }` | `404 lease_not_found` (unknown or expired) |
| `POST /lease/release` | `leaseId`, `ok?`, `error?` (truncated to 8 KiB), `model?` | `{ ok, outcome }`, `outcome ∈ success / quota / tos / model_unsupported / eligibility / auth / other / none` | `404 lease_not_found` |
| `GET /lease` | — | `{ leases: [{ leaseId, holder, accountId, email, acquiredAt, expiresAt, slot }] }` (diagnostics) | — |

Notes:
- A **pinned** account must exist, be enabled and not need re-login; cooldowns are not checked. Unpinned, the plugin's own scheduler picks; a refused slot (settled as one-shot settles it) or a token that cannot be readied moves on to the next account, never the same account twice.
- Overlay the returned `env` **as is** onto your agy process: for isolated accounts `HOME`/`USERPROFILE`/`HOMEDRIVE`/`HOMEPATH`/`GEMINI_CLI_HOME`/`ANTIGRAVITY_*`/`SSH_CONNECTION` (identical to the plugin's `isolatedHomeEnv`), the proxy variables (one uppercase spelling on Windows), `NO_PROXY` with the loopback hosts, and the quiet/headless `AGY_CLI_*`/`BROWSER`/`CI` switches. It never contains the host's own environment. `account.proxyUrl` is still returned.
- `account.home` is the HOME the plugin's own runs use for the account: the isolated dir, or **for the primary the plugin host's user profile (`os.homedir()`)**. The primary's agy conversations live there (the DSH-ASA launcher, for example, points the host's USERPROFILE at its own data directory), so to continue a primary conversation the caller sets `HOME`/`USERPROFILE` from it itself; the primary's `env` carries no HOME-relocation variables. Pinning by `accountDir` with the primary's `home` pins the primary (normalized; case-insensitive on Windows).
- `renew` within the TTL while running (no-slot leases too), then `release` **exactly once**: `ok: true` records a success, `ok: false` plus agy's error text settles the pool through the plugin's one-shot failure classification (TOS quarantine, quota cooldown, unsupported model, eligibility, signed out); omitting `ok` only releases.
- Leases are in memory only: **a DSH host restart drops every lease**; clients re-acquire (re-read `.link-endpoint.json`). Expired leases are swept without settlement. Off Windows there is no shared slot, so taking it is a no-op; selection, TTL and settlement still work.

## ⚙️ Configuration

Every key, environment variable, default and advanced option lives in **one place**: [CONFIGURATION.md](./docs/CONFIGURATION.md). The README deliberately does not duplicate that table.

Common entry points: `/plugin`, the Antigravity settings panel, `DSH_AGY_*` environment variables, and `~/.dsh/agy-link/runtime-overrides.json` (where the panel and `/agy` commands write).

## 🧩 How it works

1. **Persistent `agy acp` default & CLI (`-p`) fallback**: By default each turn (including `isAux` background calls without `--settings`/`--json-schema`) reuses persistent `agy acp` stdio JSON-RPC processes (ephemeral aux sessions are closed via `session/close` on settlement; pre-stream failures fall back to `agy -p`). Opt back into `cli` per turn via Settings or `/agy transport cli`.
2. **Per-account sandbox**: The primary account uses the system HOME/keychain; secondary accounts get an isolated HOME with their own `0600` OAuth credentials and `.bak` recovery. On Windows the credential slot is leased by identity (`parallelSameAccount`), so parallel sessions on the same account run concurrently.
3. **CLI-first quota & pooled failover**: Quotas prefer `agy -p /usage` (`quotaViaCli: true`) with fallback to `v1internal:retrieveUserQuotaSummary`; 429/quota/region/auth failures are classified per model family — cooling down, rotating the pointer, or retrying on another account.
4. **Aux routes**: Translation, image generation, title generation, and goal derivation ride the same pool through dedicated `purpose` paths without polluting a normal conversation binding.

## ❓ FAQ (short)

- **Proxy?** Export `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY` before starting DSH, or set a per-account proxy in the console.
- **A model rejects `--effort`?** The plugin learns the refusal, replays once without the flag, persists it to `effort-unsupported.json`, and hides unsupported levels for that model.
- **Quotas not updating?** They poll hourly by default (`quotaPollIntervalMs`); press “Sync” on a card, click “Refresh Quota”, or run `/agy refresh-quota`.
- **Windows console flash?** Set Windows Terminal's default terminal application to **Windows Console Host** and restart DSH; `suppressAgyAutoUpdate` also suppresses `agy`'s `--bg-updater` console chain on Windows by default.

## 📚 Documentation

- [CONFIGURATION.md](./docs/CONFIGURATION.md) — Complete configuration keys, environment variables, and defaults
- [ARCHITECTURE.md](./docs/ARCHITECTURE.md) — Layering, provider pipeline, and the HTTP route modules
- [AUTH.md](./docs/AUTH.md) — PKCE OAuth, token import, keychain isolation, and redaction
- [SECURITY-NOTES.md](./docs/SECURITY-NOTES.md) — Threat model, route confinement, `/embed` CSP, and MCP bridge guardrails
- [HEADLESS-PERMISSIONS.md](./docs/HEADLESS-PERMISSIONS.md) — Least-privilege setup for `dsh headless`
- [KNOWN-GAPS.md](./docs/KNOWN-GAPS.md) — Platform limits, multimodal staging, and upstream behaviors
- [DEVELOPMENT.md](./docs/DEVELOPMENT.md) — Verification gates and refactoring guidelines

## ⚠️ Disclaimer

This plugin only invokes the official, unmodified `agy` CLI installed locally. Use of this plugin is subject to Google Antigravity's Terms of Service.


## Support

<p align="center">
  If <strong>dsh-agy-link Plus</strong> saves you time, consider supporting ongoing development:
</p>
<p align="center">
  <a href="https://buymeacoffee.com/mjyoke1111" target="_blank" rel="noopener noreferrer">
    <img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me a Coffee" height="48">
  </a>
</p>
## License

MIT License.
