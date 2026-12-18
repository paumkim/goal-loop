/**
 * Doc citations must name the code that actually defines the thing they cite.
 * The goal-era checks lived here once; the surviving ones are:
 *   1. docs/runtime.html cites the work-loop idle constant where it is defined
 *      (`WORK_IDLE_MS` in `src/plugin/goal-loop/work-watcher.ts`), and the cited value is real;
 *   2. the coordinator README's doctor row names the recovery command the doctor prints
 *      (`release` + `pickup <slug> --agent <you>`, not the stale `claim <slug> --force`);
 *   3. docs/harness-providers.md names the marker pair install actually writes.
 * The code side is imported, never read as text: the doc side is the subject.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { WORK_IDLE_MS } from "../../src/plugin/goal-loop/work-watcher.ts"
import { handoffPathForSession } from "../../src/plugin/goal-loop/work-directive.ts"
import { BLOCK_END, BLOCK_START } from "../../packages/harness/src/install.ts"

const ROOT = join(import.meta.dir, "..", "..")
const docText = (path: string): string => readFileSync(join(ROOT, path), "utf8")

describe("doc citations name the defining code", () => {
  test("docs/runtime.html cites the work-loop idle constant where it is defined", () => {
    const runtime = docText("docs/runtime.html")
    expect(WORK_IDLE_MS).toBe(60_000)
    expect(runtime).toContain("src/plugin/goal-loop/work-watcher.ts · WORK_IDLE_MS")
    expect(runtime).toContain("1 minute")
  })

  test("docs/runtime.html cites the handoff path helper and its real shape", () => {
    const runtime = docText("docs/runtime.html")
    expect(runtime).toContain("src/plugin/goal-loop/work-directive.ts · handoffPathForSession")
    expect(handoffPathForSession("ses_doc")).toBe(".goal-loop/handoff-ses_doc.md")
  })

  test("coordinator README's doctor row names the recovery command the doctor prints", () => {
    const readme = docText("packages/coordinator/README.md")
    const doctorLine = readme.split(/\r?\n/).find((line) => line.startsWith("status --json:")) ?? ""
    expect(doctorLine).toContain("coordinator pickup <slug> --agent <you>")
    expect(doctorLine).not.toContain("coordinator claim <slug> --force")
    expect(docText("packages/coordinator/bin/coordinator")).toContain('reclaim="coordinator pickup $slug --agent <you>"')
  })

  test("harness-providers doc names the marker pair install actually writes", () => {
    expect(BLOCK_START).toBe("<!-- goal-loop:harness:start -->")
    expect(BLOCK_END).toBe("<!-- goal-loop:harness:end -->")
    const doc = docText("docs/harness-providers.md")
    expect(doc).toContain(BLOCK_START)
    expect(doc).toContain(BLOCK_END)
    expect(doc).not.toContain("`<!-- goal-loop:harness -->` markers")
  })
})
