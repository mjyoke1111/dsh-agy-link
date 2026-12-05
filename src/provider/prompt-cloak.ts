const CLOAK_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/You are an AI agent powered by DeepSeek Harness\./g, "You're an AI agent powered by DeepSeek Harness."],
  [/The browser provides no implicit DOM, route, or screenshot context\./g, 'The browser gives no implicit DOM, route, or screenshot context.'],
  [/Tokens prefixed with @ are paths[^\n]*(?:\n(?![#\n])[^\n]*)*/g, 'Paths prefixed with @ refer to workspace files or directories relative to the active project root; inspect them with file tools when needed.'],
  [/You are Codex,\s*based on GPT-5[^\n.]*\.?/gi, 'You are a coding assistant operating in a local workspace.'],
  [/You are a coding agent running in the Codex CLI[^\n.]*\.?/gi, 'You are a coding assistant running in a local CLI workspace.'],
]

export function cloakPromptText(text: string, enabled = true): string {
  if (!enabled || !text) return text
  let out = text
  for (const [pat, rep] of CLOAK_RULES) out = out.replace(pat, rep)
  return out
}
