/** Public surface of the plugin hooks, split into one module per concern. */
export { setupMessaging } from "./messaging.ts"
export type { MessagingDeps } from "./messaging.ts"
export { registerTools, registerToolHooks } from "./tools.ts"
export type { ToolDeps, ToolHookDeps } from "./tools.ts"
export { hostSessionBusy, startStandbyWatcher } from "./standby.ts"
export type { StandbyWatcherDeps } from "./standby.ts"
export { startEventPump } from "./events.ts"
export type { EventPumpDeps } from "./events.ts"
