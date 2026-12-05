import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { AgyEvent, AgyTransportMode, PermissionMode } from './types.ts'

export type KnownAgyPurpose = 'chat' | 'compaction' | 'session-title' | 'translation' | 'image'
export type AgyPurpose = KnownAgyPurpose | (string & {})
export interface AgyTranslateSession { setup: string; text: string }
export interface AgyAccountInfo { id: string; home: string }
export interface BridgeLease { serverName: string; bind(owner: string): string; resume(): void; hold?(until: Promise<void>): void; close(): void }
export type AgyGenerateOptions = Omit<GenerateOptions, 'purpose'> & {
  purpose?: AgyPurpose; agyTranslateSession?: AgyTranslateSession; agyImagePrompt?: string
  agyPermissionMode?: PermissionMode; agyAgent?: string; agySettings?: string | Record<string, unknown>
  agyJsonSchema?: string | Record<string, unknown>; agySandbox?: boolean; agyTransport?: AgyTransportMode
  agyOnEvent?: (ev: AgyEvent) => void; agyOnAccount?: (info: AgyAccountInfo) => void
  agyQuotaModel?: string; agyAvoidAccountIds?: readonly string[]
}
