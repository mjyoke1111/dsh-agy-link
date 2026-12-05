# Security Policy

## Supported Versions

Security fixes are applied to `main` and shipped in the latest `<upstream>-plus.<rev>` release. Because this repository continuously merges upstream [`amlyczz/dsh-agy-link`](https://github.com/amlyczz/dsh-agy-link) updates via automated CI, please verify you are running the latest release before reporting an issue.

| Version | Supported |
| --- | --- |
| Latest `*-plus.*` release on `main` | Yes |
| Older releases | No (please upgrade) |

---

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, pull requests, or discussions.**

Instead, submit a confidential report using **GitHub Private Vulnerability Reporting**:

- 👉 **[Open a Private Security Advisory](https://github.com/mjyoke1111/dsh-agy-link/security/advisories/new)**

If your report affects shared upstream code from `amlyczz/dsh-agy-link`, we will coordinate disclosure with the upstream maintainers so fixes can be landed safely across both repositories.

### What to Include

To help us reproduce and triage quickly, please include:

- Affected `dsh-agy-link` version (`package.json` / release tag), `agy --version`, Node.js version, and OS
- Clear description of the vulnerability, affected component/route, and potential impact
- Minimal step-by-step reproduction or proof-of-concept
- **Redacted** diagnostics only (e.g. `/agy doctor` output) — **never** include real OAuth tokens, authorization codes, browser cookies, or proxy passwords

### Disclosure Process

- **Acknowledgment:** We aim to acknowledge new reports within **72 hours**.
- **Triage & Fix:** We will investigate, confirm severity, and work with you on a minimal, tested fix.
- **Release & Credit:** Once a patched release is published, we will publish a security advisory and credit reporters who wish to be acknowledged.

---

## Security Architecture Summary

`dsh-agy-link` is engineered with strict local-host, credential, and transport boundaries. For the full threat model and implementation details, read [**`docs/SECURITY-NOTES.md`**](./docs/SECURITY-NOTES.md) (and the normative specs in [`.spec/security-hardening.md`](./.spec/security-hardening.md), [`docs/AUTH.md`](./docs/AUTH.md), and [`docs/HEADLESS-PERMISSIONS.md`](./docs/HEADLESS-PERMISSIONS.md)).

### Credential Handling (`0600` Atomic Storage & Isolation)

- **Atomic `0600` credential files:** Per-account OAuth token files and `.bak` backups are written atomically with owner-only `0600` permissions.
- **Strict account sandbox isolation:** Secondary accounts run in isolated HOME directories. `EcosystemService` syncs only an explicit allowlist of primary customizations (`plugins`, `skills`, `rules`, `agents`, and MCP config) while explicitly excluding `.env`, OAuth tokens (`.bak`, `.primary-credential.json`), private keys (`.pem` / `.key`), logs, conversations, and keychains.
- **Credential-grant integrity:** Windows Credential Manager handoffs verify refresh-token fingerprints (`sameCredentialGrant`) so foreign credentials can never overwrite a saved account file.
- **No cross-provider access:** DSH API keys and other providers' credentials are never read or modified.
- **Automatic diagnostic redaction:** `/agy doctor` strips Google auth URLs, `4/...` authorization codes, `ya29.*` access tokens, `1//...` refresh tokens, JWTs, API keys, and proxy credentials before emitting output.

### No Telemetry

- `dsh-agy-link` collects **zero telemetry** and makes no analytics or phone-home requests.
- Outbound `agy` CLI telemetry is disabled by default (`disableTelemetry: true` / `DSH_AGY_DISABLE_TELEMETRY`), setting `DISABLE_TELEMETRY=1`, `GOOGLE_CLOUD_DISABLE_TELEMETRY=1`, and `ANTIGRAVITY_DISABLE_TELEMETRY=1` on spawned `agy` processes.
- Model inference is executed exclusively through the **official, unmodified `agy` binary** spawned with explicit `argv` arrays (no shell interpolation). Node.js HTTP is restricted strictly to OAuth token refresh/userinfo and consumer quota summary reads.

### CSRF, Origin & Local HTTP Route Gates

- **Cross-origin / CSRF protection:** All `/plugins/agy-link/*` routes pass through `authorizePluginRequest`, which delegates to DSH's `HostConnectionService` Host/Origin/trustedHosts and browser authentication fence (returning `401` / `403` on unauthenticated or untrusted cross-origin callers), rejects `Sec-Fetch-Site: cross-site` and `Origin: null` requests, and never emits wildcard `Access-Control-Allow-Origin: *` headers.
- **Strictly confined file opening (`/plugins/agy-link/open`):** Enforced as `POST`-only (`405` on `GET` to prevent markdown/image auto-triggers), blocked for remote/tunneled browsers (`isRemoteOpenBlocked`), confined via `realpathSync` to allowed workspace/media/brain directories, and protected by sensitive-path (`.ssh`, `.aws`, `.gnupg`, `.kube`, `.dsh`, `.gemini/antigravity-cli`, `.env`, private keys) and executable-extension denylists.
- **Sandboxed embeds & bounded bodies:** `/plugins/agy-link/embed` serves only confined local `.html` artifacts (up to 2 MiB) under strict CSP (`default-src 'none'`, `connect-src 'none'`) inside `<iframe sandbox="allow-scripts">` (no `allow-same-origin`). Request bodies are capped (`1 MiB` on plugin routes, `8 MiB` on loopback MCP `/call`), and the loopback MCP bridge enforces a constant-time random bearer token plus `mcpToolAllowlist`.

For complete details on every guardrail, see [**`docs/SECURITY-NOTES.md`**](./docs/SECURITY-NOTES.md).
