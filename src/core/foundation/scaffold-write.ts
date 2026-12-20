/**
 * Contained create-if-missing writes for the startup scaffold. Every target is checked
 * against the project root before anything is created: a symlinked ancestor directory
 * (a committed `.agents`, `docs` or `.goal-loop` link) must never redirect a scaffold
 * write, or the mkdir before it, outside the project.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { pathPresence } from "./presence.ts"
import { workspaceContainmentError } from "./workspace-containment.ts"

/** Create `dir` when absent, skipping a target that escapes the project with a trace. */
export function ensureDir(projectRoot: string, dir: string, rel: string, created: string[], existing: string[], notes: string[] = []): void {
  const containmentError = workspaceContainmentError(projectRoot, [dir])
  if (containmentError !== undefined) {
    notes.push(`${rel}: ${containmentError}; left untouched`)
    existing.push(rel)
    return
  }
  if (pathPresence(dir) !== "absent") {
    existing.push(rel)
    return
  }
  mkdirSync(dir, { recursive: true })
  created.push(rel)
}

/** Write `path` when absent (`wx`), skipping a target that escapes the project with a trace. */
export function ensureFile(projectRoot: string, path: string, rel: string, content: string, created: string[], existing: string[], notes: string[] = []): void {
  const containmentError = workspaceContainmentError(projectRoot, [path])
  if (containmentError !== undefined) {
    notes.push(`${rel}: ${containmentError}; left untouched`)
    existing.push(rel)
    return
  }
  if (pathPresence(path) !== "absent") {
    existing.push(rel)
    return
  }
  mkdirSync(dirname(path), { recursive: true })
  try {
    // `wx` is the atomic backstop: a file created between the probe and here still wins.
    writeFileSync(path, content.endsWith("\n") ? content : `${content}\n`, { encoding: "utf8", flag: "wx" })
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "EEXIST") {
      existing.push(rel)
      return
    }
    throw error
  }
  created.push(rel)
}
