/**
 * Pins the README merge-next contract against the command's actual selection rule:
 * `do_merge_next` never picks "the oldest submitted lease" on its own — from the main
 * checkout it refuses and names the submitted leases, and another agent's lease always
 * needs an explicit `--target`. A caller following the README must learn that up front.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8")
const mergeNextLine = readme.split("\n").find((line) => line.startsWith("merge-next:")) ?? ""
const mergeNextEnvLine = readme.split("\n").find((line) => line.startsWith("merge-next env:")) ?? ""

describe("coordinator README merge-next contract", () => {
  test("does not describe merge-next as landing the oldest submitted lease by default", () => {
    expect(mergeNextLine).not.toContain("oldest submitted lease")
  })

  test("states the explicit-target rule: own lease from its worktree, anyone's lease by name", () => {
    expect(mergeNextLine).toContain("--target")
    expect(mergeNextLine).toContain("wt/<slug>")
  })

  test("states the FIFO-head precondition the command enforces", () => {
    expect(mergeNextLine).toContain("FIFO head")
  })

  test("documents every merge-next env switch the shell actually consumes", () => {
    expect(mergeNextEnvLine).toContain("COORDINATOR_SKIP_SPEC_WRITE")
    expect(mergeNextEnvLine).toContain("COORDINATOR_SKIP_DOCS_WATCH")
    expect(mergeNextEnvLine).toContain("COORDINATOR_CHECK_CMD")
    expect(mergeNextEnvLine).toContain("CHECK_COMMAND")
  })

  test("states the fail-closed deletion rule for load-bearing merged-tree files", () => {
    expect(mergeNextEnvLine).toContain("script/gate/spec-check.ts")
    expect(mergeNextEnvLine).toContain("script/gate/docs-watch.ts")
    expect(mergeNextEnvLine).toContain("package.json")
    expect(mergeNextEnvLine).toContain("fails closed")
  })
})
