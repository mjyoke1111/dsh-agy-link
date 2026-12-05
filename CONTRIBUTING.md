# Contributing to `dsh-agy-link`

Thank you for your interest in contributing to **`dsh-agy-link` (Plus Edition)**! Whether you are fixing a bug, improving documentation, adding tests, or refining translations, we appreciate your help.

> **Upstream-first note:** This repository is a continuously synced fork of [`amlyczz/dsh-agy-link`](https://github.com/amlyczz/dsh-agy-link). General bug fixes and improvements that benefit all users are welcome both here and upstream. Fork-specific features (such as `/aswarm`, `btwInline`, 12-language unified localization, and automated sync workflows) live directly in this repository.

---

## Prerequisites

- **Node.js `>= 24.0.0`** (required by `package.json` `engines.node` and native `--experimental-transform-types` TypeScript test execution)
- **npm** (use `npm ci` for deterministic lockfile installs)
- **Google Antigravity (`agy` CLI)** — optional for running unit/integration tests (all automated tests run offline in isolated sandboxes), required only for live manual testing against DSH

---

## Getting Started

1. Fork [`mjyoke1111/dsh-agy-link`](https://github.com/mjyoke1111/dsh-agy-link) and clone your fork:
   ```bash
   git clone https://github.com/<your-username>/dsh-agy-link.git
   cd dsh-agy-link
   ```
2. Install dependencies:
   ```bash
   npm ci
   ```
3. Create a focused feature or fix branch:
   ```bash
   git checkout -b feat/your-change
   ```

---

## Development & Testing Workflow

`dsh-agy-link` follows a **two-loop testing workflow** (see [`AGENTS.md`](./AGENTS.md) and [`.spec/testing.md`](./.spec/testing.md)):

### 1. Fast Inner Loop (TDD — 0.3s to 3s)

Use the fast runner during day-to-day coding instead of waiting on the full 1,100+ test suite:

```bash
# Auto-select tests affected by your Git diff
npm run test:fast

# Filter by module or feature keyword
npm run test:fast -- models
npm run test:fast -- swarm
npm run test:fast -- locale

# Run a single test file directly
node --experimental-transform-types --test test/common/config-docs-consistency.test.ts
```

### 2. Full Verification Gates (Required Before Opening a PR)

Run the complete local verification suite before submitting a pull request:

```bash
npm run check && npm run lint:arch && npm run lint:budget && npm run build && npm run test:coverage
```

| Gate | Command | What it verifies |
| --- | --- | --- |
| Typecheck | `npm run check` | `tsc --noEmit` across the codebase |
| Architecture | `npm run lint:arch` | Modular-monolith layer import direction (`scripts/check-architecture.mjs`) |
| Size Budget | `npm run lint:budget` | New files `<= 600` lines, target-layer functions `<= 120` lines, and legacy ratchet ceilings (`scripts/check-budgets.mjs`) |
| Build | `npm run build` | `tsdown` server, client, and CLI bundles |
| Full Suite & Coverage | `npm run test:coverage` | All `test/**/*.test.ts` with minimum thresholds: **85% lines**, **80% branches**, **80% functions** |

You can also run `npm run verify` as shorthand for `check`, `lint:arch`, `lint:budget`, `build`, and `npm test` (without coverage reporting).

---

## Architecture & Coding Conventions

Please review [`docs/DEVELOPMENT.md`](./docs/DEVELOPMENT.md), [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md), and [`.spec/README.md`](./.spec/README.md) before making structural changes:

- **Layer boundaries**: Respect the dependency direction enforced by `npm run lint:arch`:
  - `src/common/` → `common` + Node built-ins only
  - `src/domain/` → `common` only (pure rules; never import Node I/O)
  - `src/runtime/` → `common`, `domain`
  - `src/provider/` → `common`, `domain`, `runtime`
  - `src/features/` → `common`, `domain`, `runtime`, `provider`
  - `src/transport/` → `common`, `domain`, `runtime`, `provider`, `features`
  - `src/client/` → `common` only (never import `host`, `provider`, `transport`, or `index`)
- **Test layout**: Place tests in the `test/<layer>/` directory matching the code under test (see [`test/README.md`](./test/README.md)). Any test that writes to disk **must** isolate `HOME` and pool paths using `test/helpers/sandbox-env.ts` and must never touch the developer's real `~/.dsh` or `~/.gemini` directories.
- **Config & docs consistency**: Every config key and default documented in [`docs/CONFIGURATION.md`](./docs/CONFIGURATION.md) is pinned against `defaultConfig()` by `test/common/config-docs-consistency.test.ts`. Update both together whenever changing defaults or adding keys.
- **Minimal diffs**: Keep commits focused and avoid unrelated mass-formatting across untouched files.

---

## Versioning Policy (`<upstream>-plus.<rev>`)

This fork follows **SemVer 2.0.0** pre-release versioning anchored to upstream:

```text
<upstream-semver>-plus.<rev>   (e.g. 0.6.138-plus.1)
```

- **`<upstream-semver>`** matches the exact upstream `amlyczz/dsh-agy-link` release merged into `main`.
- **`-plus.<rev>`** increments monotonically (`1`, `2`, `3`, …) for fork-specific releases on the same upstream base and resets to `1` whenever a new upstream release is merged (managed by `scripts/sync-upstream-version.mjs` and `.github/workflows/upstream-sync.yml`).
- **Pull requests should not bump `package.json` versions or create Git tags.** Maintainers bump versions, update [`CHANGELOG.fork.md`](./CHANGELOG.fork.md), and publish releases explicitly.

---

## Internationalization (i18n) & Locale Parity Rules

`dsh-agy-link` Plus Edition ships **12 unified live locales**:

`en`, `zh`, `es`, `pt-BR`, `ja`, `ko`, `fr`, `de`, `ru`, `hi`, `bn`, `ar` (plus `auto`, which follows the system locale and falls back to English).

Whenever you add, rename, or remove any user-facing string or slash-command copy, you **must** maintain parity across all three layers:

1. **Client UI dictionaries (`src/client/locales/*.ts`)**:
   - Every one of the 12 locale modules (`en.ts`, `zh.ts`, `es.ts`, `ptBR.ts`, `ja.ts`, `ko.ts`, `fr.ts`, `de.ts`, `ru.ts`, `hi.ts`, `bn.ts`, `ar.ts`) must have **100% key parity** with `en.ts`.
   - Every value must be non-empty and preserve the **exact set of `{placeholder}` interpolation tokens** (e.g. `{count}`, `{model}`).
2. **Backend slash-command copy (`src/common/command-locales/*.ts`)**:
   - All 12 locale modules must provide descriptions, hints, `atwHelp`, and `tslHelp` for all 14 localized commands (`/atw`, `/tsl`, `/aplan`, `/agoal`, `/agrill`, `/aboost`, `/aswarm`, `/ateamwork`, `/aschedule`, `/abrowser`, `/acmd`, `/acompact`, `/afork`, `/alearn`).
   - **Never translate slash-command names or CLI flags** (e.g. `/atw`, `/tsl`, `--inline`, `--card`, `--wait`, `--new`, `--model`, `--effort`, `--full`, `--text`, `--print`, `--no-persist`, `--force`, `btwInline`, `auto`).
   - English (`en`) strings must remain strictly CJK-free.
3. **Plugin manifest metadata (`locale/*.json`)**:
   - Keep `meta.title` and `meta.description` updated across all 12 JSON files (`ar.json`, `bn.json`, `de.json`, `en.json`, `es.json`, `fr.json`, `hi.json`, `ja.json`, `ko.json`, `pt-BR.json`, `ru.json`, `zh.json`).

Verify locale parity before pushing:

```bash
npm run build
node --experimental-transform-types --test test/common/command-locales.test.ts test/client/client-i18n.test.ts
```

---

## Security & Process Boundaries

All contributions must preserve the project's security invariants (detailed in [`SECURITY.md`](./SECURITY.md) and [`docs/SECURITY-NOTES.md`](./docs/SECURITY-NOTES.md)):

- Spawn only the **official, unmodified `agy` binary** using explicit `argv` arrays (no shell interpolation, no spoofed inference endpoints).
- Keep OAuth credentials isolated with atomic `0600` writes and never log or emit raw tokens, auth codes, or proxy credentials.
- Route all new HTTP handlers through `src/transport/http/routes/` with origin/auth gating, confinement, bounded request bodies, and contract tests under `test/transport/http-contract-*.test.ts`.
- Preserve permission-mode warnings (`skip` maps to `--dangerously-skip-permissions`).

---

## Submitting a Pull Request

1. Ensure your branch is up to date with `main` and all local verification gates pass.
2. Fill out the [Pull Request template](./.github/PULL_REQUEST_TEMPLATE.md) clearly, linking any related issues.
3. For first-time contributors opening a fork PR, GitHub Actions holds the CI run in `action_required` until a maintainer clicks **Approve and run** — this is expected and does not indicate a failure.
