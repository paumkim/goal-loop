/**
 * Rough token estimate used only for budgeting.
 *
 * Four characters per token is deliberately conservative for ASCII code-heavy
 * text, so a pack that fits the budget here fits the real window with margin.
 * Non-ASCII text tokenizes far denser in characters (CJK and emoji run about
 * one token per character), so each non-ASCII code unit counts as a full token
 * instead of a quarter; counting surrogate halves separately only overestimates
 * astral characters, never under, which keeps the margin on the safe side.
 */
export const estimateTokens = (text: string): number => {
  const nonAscii = text.match(/[^\x00-\x7F]/g)?.length ?? 0
  return Math.ceil((text.length - nonAscii) / 4) + nonAscii
}
