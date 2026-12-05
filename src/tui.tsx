/** Facade for the TUI plugin. The implementation lives in `src/tui/app.tsx`; the build entry and all existing imports stay at this path. */
export { refreshThenStorage } from "./tui/app.tsx"
export { AGENT_ICONS, resolveToolIntent, intentGlyph, withIntentGlyph, intentWord, activityBadgeCells, intentAccent, NO_ACTIVITY, applyIntentSignal, intentForActivity, pillActivityIntent, INTENT_TTL_MS, fadeNotice, pruneActivityMapToKnownSessions, NOTICE_SIGNALS } from "./tui/intent.ts"
export type { AgentIntent, IntentSignal, ToolActivity, ActivityMap } from "./tui/intent.ts"
export { default } from "./tui/app.tsx"
