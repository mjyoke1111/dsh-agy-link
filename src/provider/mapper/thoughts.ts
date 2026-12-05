export function thinkingBanner(thoughtTokens: number): string {
  return thoughtTokens > 0 ? `[agy · ${thoughtTokens} tokens]` : '[agy]'
}

export function composeThinkingText(thoughtTokens: number, text: string | undefined, bannerAlreadyShown: boolean): string {
  const trimmed = text?.trim() ?? ''
  if (!trimmed) return `${thinkingBanner(thoughtTokens)}\n`
  return bannerAlreadyShown ? `${trimmed}\n` : `${thinkingBanner(thoughtTokens)} ${trimmed}\n`
}
