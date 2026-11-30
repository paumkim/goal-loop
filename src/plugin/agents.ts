/**
 * Thin facade kept so existing imports keep working. Agent registration (and the config-driven
 * foreground wrappers) now live in `src/agents/`; the entry point is `registerAgents(ctx)`.
 */
export { registerAgents } from "../agents/index.ts"