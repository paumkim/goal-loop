/**
 * Unit tests for `script/gate/invariant-sweep.ts` pure helpers and CLI behavior.
 * Helpers are side-effect free; the CLI test runs the script in a temp git repo.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  behaviorChanges,
  collectChangedPaths,
  diagnose,
  formatFailures,
  formatOk,
  hasChangelogCompanion,
  hasSpecCompanion,
  isBehaviorPath,
  isPendingChangelogNote,
  isPendingSpecNote,
  pathsOf,
  resolveInvariantBase,
} from "../../script/gate/invariant-sweep.ts"

const SCRIPT = join(import.meta.dir, "..", "..", "script", "gate", "invariant-sweep.ts")

describe("pathsOf", () => {
  test("parses porcelain status lines including renames and untracked", () => {
    expect(pathsOf([" M src/core/a.ts", "A  docs/changelog.html", "?? src/runtime/new.ts", "R  old -> src/core/renamed.ts", ""]).sort()).toEqual([
      "docs/changelog.html",
      "src/core/a.ts",
      "src/core/renamed.ts",
      "src/runtime/new.ts",
    ])
  })

  test("accepts plain diff --name-only lines and de-duplicates", () => {
    expect(pathsOf(["src/core/a.ts", "SPEC.md", "src/core/a.ts"])).toEqual(["SPEC.md", "src/core/a.ts"])
  })
})

describe("resolveInvariantBase", () => {
  test("undefined stays unset, a padded value is trimmed, and present-but-blank throws", () => {
    expect(resolveInvariantBase(undefined)).toBeUndefined()
    expect(resolveInvariantBase("  origin/dev  ")).toBe("origin/dev")
    expect(() => resolveInvariantBase("")).toThrow(/GOAL_INVARIANT_BASE/)
    expect(() => resolveInvariantBase("   ")).toThrow(/GOAL_INVARIANT_BASE/)
  })

  test("collectChangedPaths throws on a blank explicit base instead of treating it as unset", () => {
    expect(() => collectChangedPaths(process.cwd(), "   ")).toThrow(/GOAL_INVARIANT_BASE/)
    expect(() => collectChangedPaths(process.cwd(), "")).toThrow(/GOAL_INVARIANT_BASE/)
  })
})

describe("behavior change detection", () => {
  test("flags every shipped source surface, not just core and runtime", () => {
    expect(isBehaviorPath("src/core/prompts.ts")).toBe(true)
    expect(isBehaviorPath("src/runtime/controller.ts")).toBe(true)
    expect(isBehaviorPath("src/index.ts")).toBe(true)
    expect(isBehaviorPath("src/plugin/host-hooks.ts")).toBe(true)
    expect(isBehaviorPath("src/plugin/goal-loop/queue-adapter.ts")).toBe(true)
    expect(isBehaviorPath("src/tui.tsx")).toBe(true)
    expect(isBehaviorPath("src/tui-history.tsx")).toBe(true)
    expect(isBehaviorPath("src/tui/app.tsx")).toBe(true)
    expect(isBehaviorPath("src/hud-card.tsx")).toBe(true)
    expect(isBehaviorPath("src/status-dialog.tsx")).toBe(true)
    expect(isBehaviorPath("src/harness.ts")).toBe(true)
    expect(isBehaviorPath("bin/goal-loop.mjs")).toBe(true)
    expect(isBehaviorPath("packages/coordinator/bin/coordinator")).toBe(true)
    expect(isBehaviorPath("src/core")).toBe(false)
    expect(isBehaviorPath("src/agents/README.md")).toBe(false)
    expect(isBehaviorPath("script/gate/invariant-sweep.ts")).toBe(false)
    expect(isBehaviorPath("test/core.test.ts")).toBe(false)
    expect(isBehaviorPath("README.md")).toBe(false)
  })

  test("extracts behavior changes in stable order", () => {
    expect(behaviorChanges(["SPEC.md", "src/runtime/a.ts", "src/core/b.ts", "README.md"])).toEqual([
      "src/core/b.ts",
      "src/runtime/a.ts",
    ])
  })
})

describe("diagnose", () => {
  test("passes when there are no shipped behavior changes", () => {
    expect(diagnose(["README.md", "docs/changelog.html", "scripts/x.ts"])).toEqual([])
    expect(diagnose([])).toEqual([])
  })

  test("passes when behavior changes include both SPEC.md and docs/changelog.html", () => {
    expect(diagnose(["src/core/prompts.ts", "SPEC.md", "docs/changelog.html"])).toEqual([])
    expect(diagnose(["src/runtime/controller.ts", "test/x.test.ts", "SPEC.md", "docs/changelog.html"])).toEqual([])
  })

  test("fails listing missing companions and the behavior changes", () => {
    expect(diagnose(["src/core/prompts.ts"])).toEqual([
      "SPEC.md not updated for behavior changes",
      "docs/changelog.html not updated for behavior changes",
      "behavior changes: src/core/prompts.ts",
    ])
  })

  test("fails when only SPEC.md is missing", () => {
    expect(diagnose(["src/runtime/controller.ts", "docs/changelog.html"])).toEqual([
      "SPEC.md not updated for behavior changes",
      "behavior changes: src/runtime/controller.ts",
    ])
  })

  test("fails when only docs/changelog.html is missing", () => {
    expect(diagnose(["src/core/foundation/types.ts", "SPEC.md"])).toEqual([
      "docs/changelog.html not updated for behavior changes",
      "behavior changes: src/core/foundation/types.ts",
    ])
  })

  test("a bin-only CLI change trips the gate like a core change", () => {
    expect(diagnose(["bin/goal-loop.mjs"])).toEqual([
      "SPEC.md not updated for behavior changes",
      "docs/changelog.html not updated for behavior changes",
      "behavior changes: bin/goal-loop.mjs",
    ])
    expect(diagnose(["packages/coordinator/bin/coordinator", "SPEC.md", "docs/changelog.html"])).toEqual([])
  })
})

describe("pending changelog notes", () => {
  test("a per-slug pending note counts as the changelog companion", () => {
    expect(isPendingChangelogNote(".goal-loop/changelog-pending/my-slug.md")).toBe(true)
    expect(isPendingChangelogNote(".goal-loop/changelog-pending/nested/my-slug.md")).toBe(false)
    expect(isPendingChangelogNote(".goal-loop/changelog-pending/README.txt")).toBe(false)
    expect(isPendingChangelogNote(".goal-loop/changelog-pending/Bad Slug.md")).toBe(false)
    expect(isPendingChangelogNote("docs/changelog.html")).toBe(false)
    expect(hasChangelogCompanion(["docs/changelog.html"])).toBe(true)
    expect(hasChangelogCompanion([".goal-loop/changelog-pending/my-slug.md"])).toBe(true)
    expect(hasChangelogCompanion(["docs/other.html"])).toBe(false)
  })

  test("a pending note satisfies the changelog requirement but not SPEC.md", () => {
    expect(diagnose(["src/core/prompts.ts", "SPEC.md", ".goal-loop/changelog-pending/my-slug.md"])).toEqual([])
    expect(diagnose(["src/core/prompts.ts", ".goal-loop/changelog-pending/my-slug.md"])).toEqual([
      "SPEC.md not updated for behavior changes",
      "behavior changes: src/core/prompts.ts",
    ])
  })

  test("a file outside the pending convention does not count", () => {
    expect(diagnose(["src/core/prompts.ts", "SPEC.md", ".goal-loop/changelog-pending/README.txt"])).toEqual([
      "docs/changelog.html not updated for behavior changes",
      "behavior changes: src/core/prompts.ts",
    ])
  })
})

describe("pending spec notes", () => {
  test("a per-slug pending note counts as the SPEC companion", () => {
    expect(isPendingSpecNote(".goal-loop/spec-pending/my-slug.md")).toBe(true)
    expect(isPendingSpecNote(".goal-loop/spec-pending/nested/my-slug.md")).toBe(false)
    expect(isPendingSpecNote(".goal-loop/spec-pending/README.txt")).toBe(false)
    expect(isPendingSpecNote(".goal-loop/spec-pending/Bad Slug.md")).toBe(false)
    expect(isPendingSpecNote("SPEC.md")).toBe(false)
    expect(hasSpecCompanion(["SPEC.md"])).toBe(true)
    expect(hasSpecCompanion([".goal-loop/spec-pending/my-slug.md"])).toBe(true)
    expect(hasSpecCompanion(["docs/changelog.html"])).toBe(false)
  })

  test("both pending notes together satisfy the gate with no hand-edited SPEC.md or changelog", () => {
    expect(
      diagnose(["src/core/prompts.ts", ".goal-loop/spec-pending/my-slug.md", ".goal-loop/changelog-pending/my-slug.md"]),
    ).toEqual([])
  })

  test("a pending spec note satisfies SPEC but not the changelog", () => {
    expect(diagnose(["src/core/prompts.ts", ".goal-loop/spec-pending/my-slug.md"])).toEqual([
      "docs/changelog.html not updated for behavior changes",
      "behavior changes: src/core/prompts.ts",
    ])
    expect(diagnose(["src/core/prompts.ts", "docs/changelog.html", ".goal-loop/spec-pending/nested/x.md"])).toEqual([
      "SPEC.md not updated for behavior changes",
      "behavior changes: src/core/prompts.ts",
    ])
  })
})

describe("formatting", () => {
  test("formatFailures prefixes each failure line", () => {
    expect(formatFailures(["a", "b"])).toBe(
      "invariant-sweep: behavior changes missing required doc updates:\n  - a\n  - b",
    )
  })

  test("formatOk reports the passing invariant", () => {
    expect(formatOk()).toContain("invariant-sweep: ok")
    expect(formatOk()).toContain("SPEC.md")
    expect(formatOk()).toContain("changelog")
  })
})

describe("CLI integration (temp git repo)", () => {
  const GIT_ENV = {
    ...process.env,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
  }
  let dir: string
  const git = (args: string[]) =>
    execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: dir, env: GIT_ENV, encoding: "utf8" })
  const run = () => spawnSync("bun", [SCRIPT], { cwd: dir, encoding: "utf8", env: GIT_ENV })

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "invariant-sweep-test-"))
    git(["init", "-q", "-b", "dev"])
    mkdirSync(join(dir, "src", "core"), { recursive: true })
    mkdirSync(join(dir, "src", "runtime"), { recursive: true })
    mkdirSync(join(dir, "docs"), { recursive: true })
    writeFileSync(join(dir, "SPEC.md"), "spec\n")
    writeFileSync(join(dir, "docs", "changelog.html"), "log\n")
    writeFileSync(join(dir, "src", "core", "a.ts"), "export const a = 1\n")
    git(["add", "-A"])
    git(["commit", "-q", "-m", "init"])
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  test("passes on a clean tree with no behavior changes", () => {
    const result = run()
    expect(result.status).toBe(0)
    expect(`${result.stdout}`).toContain("invariant-sweep: ok")
  })

  test("fails when core behavior changes without SPEC.md and changelog", () => {
    writeFileSync(join(dir, "src", "core", "a.ts"), "export const a = 2\n")
    const result = run()
    expect(result.status).toBe(1)
    const out = `${result.stdout}\n${result.stderr}`
    expect(out).toContain("SPEC.md not updated")
    expect(out).toContain("docs/changelog.html not updated")
    expect(out).toContain("src/core/a.ts")
  })

  test("passes when core behavior changes include SPEC.md and docs/changelog.html", () => {
    writeFileSync(join(dir, "src", "core", "a.ts"), "export const a = 2\n")
    writeFileSync(join(dir, "SPEC.md"), "spec v2\n")
    writeFileSync(join(dir, "docs", "changelog.html"), "log v2\n")
    const result = run()
    expect(result.status).toBe(0)
    expect(`${result.stdout}`).toContain("invariant-sweep: ok")
  })

  test("passes when a pending changelog note replaces the hand-edited changelog", () => {
    writeFileSync(join(dir, "src", "core", "a.ts"), "export const a = 2\n")
    writeFileSync(join(dir, "SPEC.md"), "spec v2\n")
    mkdirSync(join(dir, ".goal-loop", "changelog-pending"), { recursive: true })
    writeFileSync(join(dir, ".goal-loop", "changelog-pending", "my-slug.md"), "note\n")
    const result = run()
    expect(result.status).toBe(0)
    expect(`${result.stdout}`).toContain("invariant-sweep: ok")
  })

  test("fails for a staged bin/ CLI change missing companions", () => {
    mkdirSync(join(dir, "bin"), { recursive: true })
    writeFileSync(join(dir, "bin", "goal-loop.mjs"), "export const x = 1\n")
    git(["add", "bin/goal-loop.mjs"])
    const result = run()
    expect(result.status).toBe(1)
    const out = `${result.stdout}\n${result.stderr}`
    expect(out).toContain("bin/goal-loop.mjs")
    expect(out).toContain("SPEC.md not updated")
  })

  test("fails for staged runtime behavior changes missing companions", () => {
    writeFileSync(join(dir, "src", "runtime", "r.ts"), "export const r = 1\n")
    git(["add", "src/runtime/r.ts"])
    const result = run()
    expect(result.status).toBe(1)
    const out = `${result.stdout}\n${result.stderr}`
    expect(out).toContain("src/runtime/r.ts")
    expect(out).toContain("SPEC.md not updated")
  })

  test("fails when a source file is renamed away from shipped source", () => {
    git(["mv", "src/core/a.ts", "docs/a.md"])
    const result = run()
    expect(result.status).toBe(1)
    const out = `${result.stdout}\n${result.stderr}`
    expect(out).toContain("src/core/a.ts")
    expect(out).toContain("SPEC.md not updated")
  })

  test("a present-but-blank GOAL_INVARIANT_BASE is an error, never unset", () => {
    const result = spawnSync("bun", [SCRIPT], {
      cwd: dir,
      encoding: "utf8",
      env: { ...GIT_ENV, GOAL_INVARIANT_BASE: "   " },
    })
    expect(result.status).toBe(1)
    expect(`${result.stdout}\n${result.stderr}`).toContain("GOAL_INVARIANT_BASE")
  })

  test("a GOAL_INVARIANT_BASE that looks like a git option is rejected without writing output", () => {
    const output = join(dir, "injected-output")
    const runResult = spawnSync("bun", [SCRIPT], {
      cwd: dir,
      encoding: "utf8",
      env: { ...GIT_ENV, GOAL_INVARIANT_BASE: `--output=${output}` },
    })
    expect(runResult.status).toBe(1)
    expect(`${runResult.stdout}\n${runResult.stderr}`).toContain("invalid change-set base")
    expect(existsSync(output)).toBe(false)
    expect(existsSync(`${output}..HEAD`)).toBe(false)
  })
})
