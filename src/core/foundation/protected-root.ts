/**
 * Protected-root guard: the directories where goal-loop must never bootstrap a project
 * workspace. The filesystem root and the home directory (and home's ancestors) are shared
 * machine territory, not project folders. Seeding `.goal-loop/`, workflow docs, gitignore
 * rules or diagnostics there leaves files the user cannot attribute to any project. A
 * specific folder below home is fine: that is where a project actually lives.
 *
 * Identity is by canonical path (realpath when readable), so a symlinked home still
 * matches; the ancestor test walks path components, so `/home/user-old` never matches
 * `/home/user`.
 */
import { realpathSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, parse, resolve } from "node:path"
import { parseBool } from "../parse.ts"

/** Why a directory is protected: it is not a project folder. */
export type ProtectedRootReason = "filesystem root" | "home directory" | "ancestor of the home directory"

/** Explicit user request to write in a protected root anyway (canonical true spellings). */
export const PROTECTED_ROOT_OVERRIDE_ENV = "GOAL_LOOP_ALLOW_PROTECTED_ROOT"

function canonical(path: string): string {
  const absolute = resolve(path)
  try {
    return realpathSync(absolute)
  } catch {
    // Absent or unreadable: the resolved path is the best identity available.
    return absolute
  }
}

/**
 * The home directory as the user sees it. `$HOME` wins over `os.homedir()`: containers and
 * `sudo -H` runs set HOME to the real working home, while Bun's homedir() reads the passwd
 * entry and ignores the override. Falls back to homedir() when HOME is absent or blank.
 */
function homeDirectory(): string {
  const fromEnv = process.env.HOME?.trim()
  return fromEnv ? fromEnv : homedir()
}

/** Why `directory` is protected, or undefined when it is an ordinary project directory. */
export function protectedRootReason(directory: string, home: string = homeDirectory()): ProtectedRootReason | undefined {
  const target = canonical(directory)
  if (target === parse(target).root) return "filesystem root"
  const canonicalHome = canonical(home)
  if (target === canonicalHome) return "home directory"
  for (let ancestor = dirname(canonicalHome); ; ancestor = dirname(ancestor)) {
    if (target === ancestor) return "ancestor of the home directory"
    if (ancestor === parse(ancestor).root) return undefined
  }
}

/** Whether the explicit override is set. Only canonical true spellings ("1"/"true"/"yes"/"on") disable the guard. */
export function protectedRootOverride(env: NodeJS.ProcessEnv = process.env): boolean {
  return parseBool(env[PROTECTED_ROOT_OVERRIDE_ENV]) === true
}

/** The reason project-scoped writes must be refused in `directory`; undefined when allowed. */
export function protectedRootBlocked(directory: string, home: string = homeDirectory(), env: NodeJS.ProcessEnv = process.env): ProtectedRootReason | undefined {
  if (protectedRootOverride(env)) return undefined
  return protectedRootReason(directory, home)
}
