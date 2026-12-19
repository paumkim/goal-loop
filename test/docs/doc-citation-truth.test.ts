/**
 * Doc citations must name the code that actually defines the thing they cite.
 * The goal-era checks lived here once; the surviving ones are:
 *   1. docs/runtime.html cites the work-loop idle constant where it is defined
 *      (`WORK_IDLE_MS` in `src/plugin/goal-loop/work-watcher.ts`), and the cited value is real;
 *   2. the coordinator README's doctor row names the recovery command the doctor prints
 *      (`release` + `pickup <slug> --agent <you>`, not the stale `claim <slug> --force`);
 *   3. docs/harness-providers.md names the marker pair install actually writes;
 *   4. ADR 0001 names only the src/ layers that exist (no retired `src/agents`) and no
 *      facade exceptions the checker does not inventory;
 *   5. GLOSSARY's selfcleanup entry matches the script: dry-run by default, and
 *      `bun run selfcleanup` passes `--apply`;
 *   6. CONTRIBUTING names both pending-note companions `check:invariant` accepts;
 *   7. docs/parallel-work.md does not offer a re-submit that merge-next refuses;
 *   8. docs/index.html states the git-init default and its opt-out, matching docs/install.html.
 * The code side is imported, never read as text: the doc side is the subject.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { WORK_IDLE_MS } from "../../src/plugin/goal-loop/work-watcher.ts"
import { handoffPathForSession } from "../../src/plugin/goal-loop/work-directive.ts"
import { BLOCK_END, BLOCK_START } from "../../packages/harness/src/install.ts"
import { hasChangelogCompanion, hasSpecCompanion } from "../../script/gate/invariant-sweep.ts"
import { NO_GIT_INIT_ENV } from "../../src/core/foundation/workspace-init.ts"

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

  test("ADR 0001 names only the layers that exist and no phantom facade exceptions", () => {
    const adr = docText("docs/adr/0001-vertical-slice-boundaries.md")
    expect(adr).not.toContain("src/agents")
    expect(adr).toContain("`src/core` (shared) < `src/runtime` < `src/plugin` + `src/tui`")
    expect(adr).toContain("No facade exceptions are inventoried")
    expect(adr).not.toContain("four documented core facades")
  })

  test("GLOSSARY's selfcleanup entry matches what the command does", () => {
    const line = docText("GLOSSARY.md").split(/\r?\n/).find((l) => l.startsWith("Canonical: selfcleanup")) ?? ""
    expect(line).toContain("`bun run selfcleanup` passes `--apply`")
    expect(line).not.toContain("`bun run selfcleanup`: dry-run by default")
    const pkg = JSON.parse(docText("package.json")) as { scripts: Record<string, string> }
    expect(pkg.scripts.selfcleanup).toBe("bun script/gate/selfcleanup.ts --apply")
  })

  test("CONTRIBUTING names both pending-note companions check:invariant accepts", () => {
    const contributing = docText("CONTRIBUTING.md")
    expect(contributing).toContain(".goal-loop/spec-pending/<slug>.md")
    expect(contributing).toContain(".goal-loop/changelog-pending/<slug>.md")
    expect(hasSpecCompanion([".goal-loop/spec-pending/x.md"])).toBe(true)
    expect(hasSpecCompanion(["src/core/x.ts"])).toBe(false)
    expect(hasChangelogCompanion([".goal-loop/changelog-pending/x.md"])).toBe(true)
    expect(hasChangelogCompanion(["src/core/x.ts"])).toBe(false)
  })

  test("docs/index.html states the git-init default and its opt-out like docs/install.html", () => {
    expect(NO_GIT_INIT_ENV).toBe("GOAL_LOOP_NO_GIT_INIT")
    const index = docText("docs/index.html")
    const install = docText("docs/install.html")
    // The default is git-init with a first commit; the runtime-only startup is the opt-out.
    for (const page of [index, install]) expect(page).toContain(`<code>${NO_GIT_INIT_ENV}=1</code>`)
    expect(index).not.toContain("Outside a git repo it sets up")
  })

  test("parallel-work never offers a re-submit that merge-next refuses", () => {
    const protocol = docText("docs/parallel-work.md")
    expect(protocol).not.toContain("discarded or re-submitted")
    expect(protocol).toContain("a submitted lease cannot be re-submitted")
    expect(docText("packages/coordinator/bin/merge-next.sh")).toContain("a submitted lease cannot be re-submitted")
  })
})
