/** Shared command types: the dependency bundle every registered command receives. */
import type { Plugin } from "@opencode/plugin"
import type { EmitterPort, SessionPort } from "../../runtime/ports.ts"

type CommandTransform = Plugin.Context["command"]["transform"]
export type CommandEditor = Parameters<Parameters<CommandTransform>[0]>[0]
type AddedCommand = Parameters<CommandEditor["add"]>[0]
export type CommandExecuteArgs = Parameters<NonNullable<AddedCommand["execute"]>>[0]

export interface CommandDeps {
  readonly ctx: Plugin.Context
  readonly emit: EmitterPort
  readonly session: SessionPort
  readonly resetPending: Map<string, string>
}
