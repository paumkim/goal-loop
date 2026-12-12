/**
 * Shared presence probes. Only ENOENT/ENOTDIR prove a path absent; ELOOP/EACCES leave it unknown,
 * and unknown is never "safe to write". `lstat` is deliberate: the entry itself is what a write
 * would replace, so a dangling symlink counts as present and is never written through.
 */
import { lstatSync } from "node:fs"

/** Only ENOENT/ENOTDIR prove absence; any other error leaves presence unknown. */
export function provesAbsence(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}

/** Tri-state probe: "absent" only when the filesystem proves it. */
export function pathPresence(path: string): "present" | "absent" | "unknown" {
  try {
    lstatSync(path)
    return "present"
  } catch (error) {
    return provesAbsence(error) ? "absent" : "unknown"
  }
}

/** Detection probe: true when present or presence-unknown. */
export function presentOrUnknown(path: string): boolean {
  return pathPresence(path) !== "absent"
}
