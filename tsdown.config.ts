import { defineConfig } from "tsdown";
import { chmodSync, cpSync } from "node:fs";
import { join } from "node:path";

const hostExternals = [/^@deepseek-ai\//, "qrcode", /^node:/];
const nodeBase = { outDir: "dist", format: ["esm"] as const, platform: "node" as const, target: "es2024" as const, dts: false, clean: false, fixedExtension: false };

// Reserved names keep legacy source-regex assertions in client-plugin-meta & translation-client tests green.
const clientReserved = [
  "setCfg", "translateModelOptions", "translateEffortOptions",
  "existing", "doc", "STYLE_ID", "CSS", "CSS$1", "CSS$2",
  "ACTION_STATE", "ACTION_INFLIGHT", "setActionState", "key", "probe", "BUSY_POLL_MS",
];

export default defineConfig([
  { ...nodeBase, entry: { index: "src/index.ts" }, dts: true, clean: true, minify: true, deps: { neverBundle: hostExternals, onlyBundle: false } },
  {
    ...nodeBase,
    entry: { bridge: "src/host/bridge.mjs" },
    deps: { neverBundle: [/^node:/] },
    outputOptions: { entryFileNames: "bridge.mjs" },
    onSuccess: () => { cpSync(join(import.meta.dirname, "src/host/bridge.mjs"), join(import.meta.dirname, "dist/bridge.mjs")); },
  },
  {
    ...nodeBase,
    entry: { "mcp-sanitize": "src/host/mcp-sanitize-shim.ts" },
    minify: true,
    deps: { neverBundle: [/^node:/] },
    outputOptions: { entryFileNames: "mcp-sanitize.mjs" },
  },
  {
    ...nodeBase,
    entry: { "cli-image": "src/cli/image.ts" },
    minify: true,
    deps: { neverBundle: [/^node:/], onlyBundle: false },
    outputOptions: { entryFileNames: "cli-image.mjs", banner: "#!/usr/bin/env node" },
    onSuccess: () => { chmodSync(join(import.meta.dirname, "dist/cli-image.mjs"), 0o755); },
  },
  {
    entry: { client: "src/client/index.ts" },
    outDir: "dist",
    format: ["cjs"],
    platform: "browser",
    target: "es2024",
    dts: false,
    clean: false,
    minify: { compress: false, mangle: { reserved: clientReserved }, codegen: { removeWhitespace: true } },
    fixedExtension: false,
    deps: { neverBundle: [/^@deepseek-ai\//, "react", "react-dom", "react/jsx-runtime"] },
    outputOptions: {
      entryFileNames: "client.js",
      comments: false,
      banner: `window.__ModuleLoader__.load({ id: "dsh-agy-link", factory: (require) => {`,
      intro: "var module = { exports: {} }; var exports = module.exports;",
      footer: "return module.exports; } });",
    },
  },
]);
