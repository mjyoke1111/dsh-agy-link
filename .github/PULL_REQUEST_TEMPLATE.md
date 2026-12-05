## Summary

<!-- Concise summary of what this PR changes. -->

## Motivation & Context

<!-- Why is this change needed? Link related issues with `Closes #123` if applicable. -->

## Verification Checklist

- [ ] Implementation follows architecture boundaries (`docs/ARCHITECTURE.md`, `docs/DEVELOPMENT.md`)
- [ ] Unit/integration tests added or updated under the matching `test/<layer>/` directory (disk writes isolated with `test/helpers/sandbox-env.ts`)
- [ ] `npm run check` (`tsc --noEmit`) passes
- [ ] `npm run lint:arch` and `npm run lint:budget` pass
- [ ] `npm run build` passes
- [ ] `npm run test:coverage` (or `npm test`) passes with zero failures
- [ ] Locale parity verified across all 12 locales (`test/common/command-locales.test.ts` & `test/client/client-i18n.test.ts`) if UI or slash-command copy changed
- [ ] Config documentation parity verified (`test/common/config-docs-consistency.test.ts`) if config keys or defaults changed
- [ ] Relevant documentation updated (`docs/`, `README.md`, or `CHANGELOG.fork.md` as appropriate)

## Security & Boundary Check

- [ ] Spawns only the official, unmodified `agy` binary via explicit `argv` arrays (no shell interpolation, no spoofed inference endpoints)
- [ ] Preserves `0600` atomic credential storage and isolated account boundaries (no raw tokens, auth codes, or secrets logged)
- [ ] Any new or modified HTTP route enforces `authorizePluginRequest`, path confinement, and bounded request bodies
- [ ] Permission-mode warnings preserved (`skip` maps to `--dangerously-skip-permissions`)
