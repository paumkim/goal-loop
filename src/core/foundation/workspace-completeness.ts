/**
 * Workspace completeness: the read-only checklist for the generated place a fresh
 * project, clone or machine starts from.
 *
 * The startup scaffold seeds a fixed set of workflow artifacts. A next agent should not
 * have to rediscover which of them are missing: this audit groups them by concern
 * (structure, conventions, workflow, tooling), reports what is present, and names what
 * the next startup will seed. It only reads — creation stays with the scaffold, so the
 * audit can never race or clobber user edits.
 */
import { join, resolve } from "node:path"
import { findRepository } from "../coordinator/git.ts"
import { pathPresence } from "./presence.ts"
export type WorkspaceBucketName = "structure" | "conventions" | "workflow" | "tooling"
export interface WorkspaceBucketItem {
  readonly path: string
  readonly present: boolean
}
export interface WorkspaceBucket {
  readonly name: WorkspaceBucketName
  readonly items: readonly WorkspaceBucketItem[]
  readonly complete: boolean
}
export interface WorkspaceCompleteness {
  readonly root: string
  readonly buckets: readonly WorkspaceBucket[]
  readonly missing: readonly string[]
  readonly complete: boolean
}
/** Generated artifacts per concern bucket. Every path is seeded by the startup scaffold. */
const BUCKETS: ReadonlyArray<{ readonly name: WorkspaceBucketName; readonly paths: readonly string[] }> = [
  { name: "structure", paths: ["SPEC.md", "docs/README.md"] },
  { name: "conventions", paths: ["AGENTS.md", "CONVENTIONS.md", "GLOSSARY.md", "docs/adr"] },
  { name: "workflow", paths: ["MAINTAINER.md", "script/check-boundaries.mjs", "IDEAS.md"] },
  { name: "tooling", paths: [".agents/skills/clean-code-habits/SKILL.md", "packages/coordinator/bin/coordinator", ".goal-loop/coordinator/config.json"] },
]
/** Anchor at the repository root so a subfolder status reports the whole generated place. */
function completenessRoot(directory: string): string {
  return findRepository(directory)?.root ?? resolve(directory)
}
/** Read-only: which generated artifacts exist, grouped by concern bucket. */
export function auditWorkspace(directory: string): WorkspaceCompleteness {
  const root = completenessRoot(directory)
  const buckets: WorkspaceBucket[] = []
  const missing: string[] = []
  for (const bucket of BUCKETS) {
    const items = bucket.paths.map((path) => {
      const present = pathPresence(join(root, path)) === "present"
      if (!present) missing.push(path)
      return { path, present }
    })
    buckets.push({ name: bucket.name, items, complete: items.every((item) => item.present) })
  }
  return { root, buckets, missing, complete: missing.length === 0 }
}
/** Compact text for a tool reply: one bucket per line, missing items named, no walls. */
export function formatWorkspaceCompleteness(audit: WorkspaceCompleteness): string {
  const done = audit.buckets.filter((bucket) => bucket.complete).length
  const lines = [`completeness: ${done}/${audit.buckets.length} buckets complete`]
  for (const bucket of audit.buckets) {
    const absent = bucket.items.filter((item) => !item.present).map((item) => item.path)
    lines.push(absent.length === 0 ? `${bucket.name}: ok` : `${bucket.name}: missing ${absent.join(", ")}`)
  }
  if (audit.missing.length > 0) lines.push("missing artifacts are seeded at the next startup; user edits are never overwritten")
  return lines.join("\n")
}
