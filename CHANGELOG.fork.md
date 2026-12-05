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

## `0.6.138-plus.1` (2026-12-06) — Based on upstream `0.6.138`

### Added
- **Read-only, non-interrupting Swarm Dashboard (`/aswarm status`, `/aswarm board`, `/agy swarm`)**:
  - New `src/host/commands/swarm-status.ts` inspects Antigravity's on-disk brain transcripts (`transcript.jsonl` + `transcript_full.jsonl`) directly without issuing an ACP turn or triggering `session/cancel (kill_background_tasks=true)`.
  - Displays swarm title (`swarm(action="title")`), per-worker roster names (`@worker`), lifecycle badges (`WORKING`, `WAITING`, `DONE (waiting)`, `IDLE`, `FINISHED`), step counts, last active age, `update_steps` progress, live tool activity, and chronological board posts (`post_message`).
  - Mobile-friendly plain-text layout (no wide Markdown tables) and configurable lookback window (`/aswarm status [minutes]`, `/aswarm board [minutes]`, `/agy swarm [status|board] [minutes]`).
- **Mobile-friendly inline `/atw` delivery (`btwInline` + `--inline` / `--card`)**:
  - Added boolean config key `btwInline` (default `false` so desktop Web keeps its floating dock unchanged), wired through `PluginConfig`, `DSH_AGY_BTW_INLINE`, `POST /plugins/agy-link/config`, `GET /plugins/agy-link/status`, Settings UI toggle, all 4 client locales (`en`, `zh`, `es`, `pt-BR`), and `docs/CONFIGURATION.md`.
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
