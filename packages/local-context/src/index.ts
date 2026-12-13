/**
 * local-context: local private ambient-context daemon + read-only retrieval.
 * Stable re-exports; no automatic conversation injection anywhere.
 */
// values
export { parseTimestamp, parseJsonObject, normalizeShellEvent, makeFsEvent, scrubEvent } from "./events.ts"
export type { EventSource, ContextEvent, ShellTelemetry } from "./events.ts"
export { redactSecrets, redactDeep, compileExtraPatterns, REDACTED } from "./redact.ts"
export { DEFAULT_IGNORE_SEGMENTS, DEFAULT_IGNORE_GLOBS, loadIgnoreRules, isIgnoredPath } from "./ignore.ts"
export type { IgnoreRules } from "./ignore.ts"
export { findRepoRoot, currentBranch, repoInfoFor } from "./repo.ts"
export { LIMIT_MAX, LIMIT_DEFAULT, SNIPPET_MAX_CHARS, SUMMARY_MAX_CHARS, OUTPUT_MAX_BYTES, EVENT_OUTPUT_MAX_BYTES, PAYLOAD_STORE_MAX_CHARS, RAW_RETURN_MAX_CHARS, SOCKET_LINE_MAX_BYTES, CMD_MAX_CHARS, SESSION_SUMMARY_MAX_CHARS, SESSION_SUMMARY_MAX_EVENTS, TRUNCATION_MARKER, clampLimit, truncateChars } from "./limits.ts"
export { APP_DIR_NAME, IGNORE_FILE_NAME, xdgDataHome, xdgConfigHome, xdgStateHome, xdgRuntimeDir, appDataDir, appConfigDir, appStateDir, dbPath, configPath, socketDir, socketPath } from "./paths.ts"
export { EventStore, EVENTS_SCHEMA, ftsQueryFrom, openDatabase, openDatabaseReadOnly, withReadOnly, recentEvents, searchEvents, getEvent, recreateDatabase } from "./store.ts"
export type { StoredEvent, EventFilters } from "./store.ts"
export { CONTEXT_NOTICE, parseSince, recentContext, searchContext, getEventDetail, sessionSummaryContext } from "./retrieval.ts"
export type { ContextItem, ContextPage, ContextEventDetail, RecentOptions, SearchOptions, SessionSummary, SessionSummaryOptions } from "./retrieval.ts"
export { FS_DEBOUNCE_MS, startWatcher } from "./watcher.ts"
export type { WatchedRoot, WatcherHandle } from "./watcher.ts"
export { startDaemon } from "./daemon.ts"
export type { DaemonOptions, RunningDaemon } from "./daemon.ts"
export { MCP_SERVER_NAME, MCP_SERVER_VERSION, MCP_PROTOCOL_VERSION, TOOLS, callTool, handleMessage, runMcpServer } from "./mcp.ts"
export { errorMessage, errorSignature } from "./errors.ts"
export { loadConfig } from "./config.ts"
export type { LocalContextConfig } from "./config.ts"
