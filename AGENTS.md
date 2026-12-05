# Agent Guidelines for dsh-agy-link

## 🚨 Release & Publishing Rules (Strictly Enforced)

1. **No Automatic Publishing**
   - **NEVER** publish to npm (`npm publish`) or create GitHub Releases (`gh release create` / git tags triggering release CI) automatically.
   - All release actions **MUST** receive explicit user confirmation and permission beforehand.

2. **Standard Workflow Before Release Request**
   - Implement changes and ensure local code quality gates pass (single source of truth specifications live in [`.spec/README.md`](.spec/README.md)):
     - `npm run check` (TypeScript typecheck)
     - `npm run lint:arch` & `npm run lint:budget` (Architecture & module size gates)
     - `npm run build` (Bundle and compilation)
     - `npm test` (100% test suite passing)
   - Update `CHANGELOG.md` / `CHANGELOG.fork.md` and bump `package.json` version accordingly.
   - Present a clear summary of changes, test results, and status to the user.
   - **STOP and wait for the user's explicit command** (e.g. `"release"`, `"publish"`, `"go ahead and publish"`) before creating any release or publishing a package.

---

## ⚡ Two-Loop Testing Principle

> ⚠️ **NEVER run the full test suite during day-to-day coding and TDD loops!** The full test suite contains 1,100+ test cases; routine development MUST follow the two-loop testing workflow:

1. **Inner loop (Fast TDD Loop, 0.3–2 seconds — mandatory for daily development)**:
   - Automatically run targeted tests based on Git changes: `npm run test:fast` (or `node scripts/fast-test.mjs`)
   - Run by module keyword in seconds: `npm run test:fast -- <name>` (e.g. `node scripts/fast-test.mjs models`, `node scripts/fast-test.mjs warmup`)
   - Run a single test file directly: `node --experimental-transform-types --test test/<domain>/xxx.test.ts`
   - Tests are organized into domain subdirectories mirroring `src/` layers: place new tests under the layer of the code under test; see [test/README.md](test/README.md) and [.spec/testing.md](.spec/testing.md)
2. **Outer loop (Full Regression Gate — only before opening a PR or tagging a release)**:
   - Full regression suite: `npm test` (or `npm run test:coverage` with coverage thresholds enforced)

---

## 🛠️ Project Architecture & Constraints

- **Engine & Bridge**: `dsh-agy-link` bridges Google Antigravity (`agy` CLI) into DeepSeek Harness (DSH).
- **Tool Mirroring**: Tools executed by `agy` are mirrored as native DSH tool cards via `agy_tool` dispatched inside `run_code`.
- **Idle Activity Watchdog**: Timeout management uses an activity-based idle watchdog (`refreshWatchdog`), rearming on stdout/stderr data, with a generous print-mode budget passed to the `agy` CLI.
- **Protocol Fidelity**: Maintain lossless JSON chunks (no `undefined` properties), accurate reasoning annotations, and resilient event mapping across multi-turn continuations.

---

## 🔁 Fork PR CI (Maintainer Notes)

GitHub by default pauses workflows for fork PRs from **outside collaborators / first-time contributors** in the `action_required` state. In the UI this can look like "no checks / UNSTABLE", when it is simply waiting for a maintainer to approve execution.

When handling a new fork PR:

1. Open the PR → **Checks** (or the **Actions** tab) → **Approve and run**.
2. Or via CLI: run `gh run list --event pull_request` to locate the `action_required` run, then run:
   `gh api -X POST repos/mjyoke1111/dsh-agy-link/actions/runs/<id>/approve`
3. Once approved, CI runs `check` + `lint:arch` + `lint:budget` + `build` + `test`; all `success` is the merge-ready signal.

This policy can only be adjusted in repository **Settings → Actions → General** (there is no public API to disable it). CI does not read repository secrets (`permissions: contents: read`), and approving a run permits executing the PR's untrusted code on GitHub-hosted runners.
