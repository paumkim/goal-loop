/**
 * Whether goal-loop is stopped for this machine or this project.
 *
 * The marker contract is owned by `goal-loop stop` / `goal-loop start`
 * (bin/goal-loop.mjs): an empty marker file under the user config dir stops every
 * project, one under `<project>/.goal-loop/` stops that project, and either
 * marker means stopped. This package is self-contained (it never imports the
 * root src tree), so the read is duplicated here; keep it in sync with
 * src/runtime/run-state.ts.
 */
import { lstatSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"

// Detection probe: lstat counts a dangling symlink as present; only ENOENT/ENOTDIR prove absence.
const presentOrUnknown = (path: string): boolean => {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    return code !== "ENOENT" && code !== "ENOTDIR"
  }
}

/** True when a global or project stop marker is present. */
export function isGoalLoopStopped(projectRoot: string, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const home = env.HOME?.trim() || homedir()
  const xdg = env.XDG_CONFIG_HOME
  const configHome = xdg && isAbsolute(xdg) ? xdg : join(home, ".config")
  return presentOrUnknown(join(configHome, "goal-loop", "stopped")) || presentOrUnknown(join(projectRoot, ".goal-loop", "stopped"))
}
