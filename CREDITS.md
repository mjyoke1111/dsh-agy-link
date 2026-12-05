# Credits & Attribution

`dsh-agy-link` (Plus Edition, maintained at [`mjyoke1111/dsh-agy-link`](https://github.com/mjyoke1111/dsh-agy-link)) is an open-source fork and enhanced distribution of the original [`amlyczz/dsh-agy-link`](https://github.com/amlyczz/dsh-agy-link) project, released under the same **MIT License**.

We are deeply grateful to the original author and the upstream community whose design, architecture, security engineering, and continuous improvements make this project possible.

---

## Original Project & Creator

- **[@amlyczz](https://github.com/amlyczz)** — Creator and primary maintainer of [`amlyczz/dsh-agy-link`](https://github.com/amlyczz/dsh-agy-link), who architected the DeepSeek Harness ↔ Google Antigravity (`agy` CLI) bridge, persistent `agy acp` stdio transport, multi-account OAuth pool & isolated HOME sandboxing, CLI-first quota polling, warmup engine, translation (`/tsl`), image generation (`agy_image` / `dsh-agy-image`), `/atw` side questions, Generative UI embeds, and the comprehensive specification & test suite.

---

## Upstream Community Contributors

This repository preserves the full Git commit history of `amlyczz/dsh-agy-link`. We gratefully acknowledge the many upstream contributors who reported issues, contributed fixes, built features, and hardened cross-platform support across macOS, Linux, and Windows, including:

- **[@Ronnoc](https://github.com/Ronnoc)**
- **[@CaFeZn](https://github.com/CaFeZn)**
- **[@raj601822-debug](https://github.com/raj601822-debug)**
- **[@franksong2702](https://github.com/franksong2702)** (Frank Song)
- **[@ZhangjiaxinGZS](https://github.com/ZhangjiaxinGZS)**
- **[@hjwsm1989](https://github.com/hjwsm1989)** (huangjun)
- **[@HUANGsir-JH](https://github.com/HUANGsir-JH)**
- **[@elexstra](https://github.com/elexstra)**
- **[@AlaIchhe](https://github.com/AlaIchhe)**
- **[@xiaobaifly7](https://github.com/xiaobaifly7)**
- **[@lomeliDev](https://github.com/lomeliDev)** (Miguel Lomeli)
- **[@kybconnor](https://github.com/kybconnor)** (Yanbin Kang)
- **Marcelo Karval**
- **[@michengai](https://github.com/michengai)**
- **[@hssqz](https://github.com/hssqz)**
- **[@running-syh](https://github.com/running-syh)**
- **[@superwiboy](https://github.com/superwiboy)**
- **[@skyzzq](https://github.com/skyzzq)**
- **[@fall2wish](https://github.com/fall2wish)**
- **[@angel12538](https://github.com/angel12538)**
- **[@MorseWayne](https://github.com/MorseWayne)**
- **[@Kanade-Tachibana2525](https://github.com/Kanade-Tachibana2525)**
- …and every additional contributor recorded in [`git log`](https://github.com/amlyczz/dsh-agy-link/graphs/contributors) and [`CHANGELOG.md`](./CHANGELOG.md).

---

## How This Fork Relates to Upstream

`mjyoke1111/dsh-agy-link` (Plus Edition) is designed as a **good-citizen, continuously synced downstream distribution**:

1. **Automated Upstream Tracking**: A scheduled GitHub Actions workflow ([`.github/workflows/upstream-sync.yml`](./.github/workflows/upstream-sync.yml)) checks `amlyczz/dsh-agy-link` every 6 hours, merges upstream releases into `main`, synchronizes versioning to `<upstream-semver>-plus.<rev>`, runs the full verification and coverage suite, and publishes verified GitHub Releases with prebuilt `.tgz` artifacts and `SHA256SUMS.txt`.
2. **Same MIT License**: All original upstream code and all Plus Edition enhancements — including the non-interrupting `/aswarm` dashboard, live active provider guard for `/a*` commands, mobile-friendly inline `/atw` delivery (`btwInline`), and 12-language unified live localization — are distributed under the exact same [MIT License](./LICENSE).
3. **Full History & Attribution Preserved**: Original authorship, copyright notices (`Copyright (c) 2026 dsh-agy-link contributors`), commit history, and [`CHANGELOG.md`](./CHANGELOG.md) remain intact, while fork-specific additions are documented separately in [`CHANGELOG.fork.md`](./CHANGELOG.fork.md).

---

## Ecosystem & Platform Acknowledgments

- **DeepSeek Harness (DSH)** & [`@deepseek-ai/cordis`](https://github.com/deepseek-ai) — Plugin host, session runtime, tool projection, and client slot/locale framework.
- **Google Antigravity (`agy` CLI)** — Official local CLI runtime invoked unmodified by this bridge.
- **Open-Source Dependencies** — `qrcode` (runtime), `tsdown`, `typescript`, `undici`, `jsdom`, and `react` (build/test/peer ecosystem).

> **Note:** `dsh-agy-link` is an independent community project and is not officially affiliated with, endorsed by, or sponsored by Google or DeepSeek.
