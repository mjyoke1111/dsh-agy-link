export interface RawUsage { input_tokens?: number; output_tokens?: number; thinking_tokens?: number; cache_read_tokens?: number; cache_write_tokens?: number; total_tokens?: number }
export type AgyStepKind = 'text' | 'thinking' | 'tool' | 'title' | 'subagent' | 'user-input' | 'unknown'
export interface AgyToolInfo { name: string; args?: unknown; output?: unknown; error?: string }
export type AgyEvent =
  | { kind: 'init'; conversationId?: string; model?: string; raw: unknown }
  | { kind: 'step'; stepKey: string; stepKind: AgyStepKind; text: string; fragment?: boolean; tool?: AgyToolInfo; state?: string; rawStatus?: string; usage?: RawUsage; model?: string; conversationId?: string; raw?: unknown }
  | { kind: 'result'; conversationId: string; ok: boolean; response: string; error?: string; usage: RawUsage; raw: unknown }
  | { kind: 'garbage'; line: string }
