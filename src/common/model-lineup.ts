export interface FallbackModelDef { id: string; name: string; efforts?: readonly string[] }

export const PREFERRED_GEMINI_FLASH = 'gemini-3.8-flash'
export const PREFERRED_GEMINI_HYDROGEN = 'gemini-4-hydrogen'
export const PREFERRED_GEMINI_ARGON = 'gemini-4-argon'
export const PREFERRED_IMAGE_QUOTA_MODEL = 'gemini-3.1-flash-image'
export const PREFERRED_CLAUDE = 'claude-sonnet-5-5'
export const PREFERRED_CLAUDE_OPUS = 'claude-opus-5-5'
export const PREFERRED_OPENAI = 'gpt-oss-120b-medium'

export const DEFAULT_FALLBACK_MODELS: readonly FallbackModelDef[] = [
  { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', efforts: ['low', 'medium', 'high'] },
  { id: 'gemini-helium', name: 'Gemini Helium', efforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', efforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
  { id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
  { id: 'gemini-pro-orchestrator-argon', name: 'Orchestrator (Argon)' },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: ['low', 'medium', 'high'] },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', efforts: ['low', 'medium', 'high'] },
]

export const isGeminiFamilyModel = (id: string): boolean => /gemini/i.test(typeof id === 'string' ? id : '')
