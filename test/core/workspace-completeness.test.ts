/**
 * The completeness audit is the read-only half of the one-shot workspace: it tells the next
 * agent which generated concern buckets a fresh project, clone or machine is still missing,
 * so the agent regenerates instead of rediscovering the tree. These tests pin the four
 * buckets, the idea inbox, and the read-only contract.
 */
import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ensureStartupScaffold } from "../../src/core/foundation/bootstrap.ts"
import { auditWorkspace, formatWorkspaceCompleteness } from "../../src/core/foundation/workspace-completeness.ts"
const PLUGIN_ROOT = join(import.meta.dir, "..", "..")
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-completeness-"))
  scratchDirs.push(dir)
  return dir
}
function gitRepo(): string {
  const dir = scratch()
  mkdirSync(join(dir, ".git"), { recursive: true })
  return dir
}
describe("workspace completeness", () => {
  test("an empty workspace reports every generated path missing", () => {
    const root = scratch()
    const audit = auditWorkspace(root)
    expect(audit.complete).toBe(false)
    expect(audit.buckets).toHaveLength(4)
    expect(audit.missing).toContain("SPEC.md")
    expect(audit.missing).toContain("IDEAS.md")
    const text = formatWorkspaceCompleteness(audit)
    expect(text).toContain("completeness: 0/4 buckets complete")
    expect(text).toContain("workflow: missing MAINTAINER.md, script/check-boundaries.mjs, IDEAS.md")
  })
  test("the startup scaffold fills all four buckets, including the idea inbox", () => {
    const root = gitRepo()
    ensureStartupScaffold({ projectRoot: root, pluginRoot: PLUGIN_ROOT })
    const audit = auditWorkspace(root)
    expect(audit.missing).toEqual([])
    expect(audit.complete).toBe(true)
    expect(formatWorkspaceCompleteness(audit)).toContain("completeness: 4/4 buckets complete")
    expect(audit.buckets.find((bucket) => bucket.name === "workflow")?.items).toContainEqual({ path: "IDEAS.md", present: true })
  })
  test("the audit writes nothing", () => {
    const root = scratch()
    auditWorkspace(root)
    expect(readdirSync(root)).toEqual([])
  })
})