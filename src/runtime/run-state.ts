/**
 * Whether goal-loop is stopped for this machine or this project.
 *
 * `goal-loop stop` writes an empty marker file and `goal-loop start` removes it; the CLI is
 * the only writer. Every integration reads the same two markers at load, before it registers
 * anything:
 *   - global:  `$XDG_CONFIG_HOME/goal-loop/stopped` when XDG_CONFIG_HOME is absolute, else
 *              `~/.config/goal-loop/stopped`
 *   - project: `<project root>/.goal-loop/stopped`
 * Either marker means stopped. A non-absolute XDG_CONFIG_HOME is ignored per the XDG spec
 * (never resolved against the cwd), matching the installer's config resolution in
 * bin/goal-loop.mjs.
 *
 * The marker contract is duplicated where sharing is impossible: bin/goal-loop.mjs is a
 * standalone zero-dependency CLI, packages/harness is its own package, and the Pi extension
 * loads as a single file. Keep those copies in sync with this module.
 */
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { presentOrUnknown } from "../core/foundation/presence.ts"

/** The two places a stop marker can live. */
export type RunStateMarker = "global" | "project"

export interface RunStatePaths {
  readonly global: string
  readonly project: string
}

export interface RunState {
  readonly stopped: boolean
  /** Present markers, global first; empty while running. */
  readonly markers: readonly RunStateMarker[]
  readonly paths: RunStatePaths
}

/** `$HOME` wins over the passwd entry (containers and `sudo -H` set it), like protected-root.ts. */
function homeDirectory(env: Readonly<Record<string, string | undefined>>): string {
  const fromEnv = env.HOME?.trim()
  return fromEnv ? fromEnv : homedir()
}

/** The two marker paths for an environment and a project root. */
export function runStatePaths(env: Readonly<Record<string, string | undefined>>, projectRoot: string, home = homeDirectory(env)): RunStatePaths {
  const xdg = env.XDG_CONFIG_HOME
  const configHome = xdg && isAbsolute(xdg) ? xdg : join(home, ".config")
  return { global: join(configHome, "goal-loop", "stopped"), project: join(projectRoot, ".goal-loop", "stopped") }
}

/** The effective run state: stopped when either marker is present. */
export function readRunState(env: Readonly<Record<string, string | undefined>>, projectRoot: string, home?: string): RunState {
  const paths = runStatePaths(env, projectRoot, home)
  const markers: RunStateMarker[] = []
  if (presentOrUnknown(paths.global)) markers.push("global")
  if (presentOrUnknown(paths.project)) markers.push("project")
  return { stopped: markers.length > 0, markers, paths }
}
