/**
 * RPC-facing surface of the controller. The RPC methods themselves are owned by
 * GoalController in core.ts; this module only re-exports that surface so RPC wiring has
 * a stable import path that never cycles back through the legacy facade.
 */
export { GoalController } from "./core.ts"
