/**
 * Rough token estimate used only for budgeting.
 *
 * Four characters per token is deliberately conservative for code-heavy text,
 * so a pack that fits the budget here fits the real window with margin.
 */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4)
