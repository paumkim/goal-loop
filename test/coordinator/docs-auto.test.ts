/** docs-auto: pipeline-owned changelog + SPEC anchor generation for coordinator merges. */
import { describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { REGION_END, REGION_START } from "../../script/diag/spec-anchors.ts"
import { applyAutoDocs, deriveNote, hasBehaviorChange, insertBehaviorChange, isRelevantSubject, NOTE_MAX } from "../../script/gate/docs-auto.ts"

const SCRIPT = join(import.meta.dir, "..", "..", "script", "gate", "docs-auto.ts")
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
  GIT_EDITOR: "true",
}
const git = (dir: string, args: string[]) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", "-C", dir, ...args], { env: GIT_ENV, encoding: "utf8" }).trim()

const SPEC = `# SPEC\n\n${REGION_START}\n${REGION_END}\n`
const PAGE = "<!doctype html><html><body>\n<!-- changes:start -->\n<!-- changes:end -->\n</body></html>\n"

describe("applyAutoDocs", () => {
  test("inserts a factual behavior-change once, before the changes table", () => {
    const out = applyAutoDocs(PAGE, SPEC, "my-slug", "note")
    expect(out.changelog).toContain("<!-- behavior-change: my-slug — note -->")
    expect(out.changelog.indexOf("behavior-change: my-slug")).toBeLessThan(out.changelog.indexOf("<!-- changes:start -->"))
    expect(out.changelog.trimEnd().endsWith("</body></html>")).toBe(true)
    expect(applyAutoDocs(out.changelog, out.spec, "my-slug", "note").changelog).toBe(out.changelog)
  })

  test("preserves agent-authored behavior-change and SPEC prose", () => {
    const changelog = `${PAGE}\n<!-- behavior-change: my-slug — hand written. -->\n`
    const spec = SPEC.replace(REGION_END, `<!-- workstream:my-slug:start -->\n### prose\n<!-- workstream:my-slug:end -->\n${REGION_END}`)
    const out = applyAutoDocs(changelog, spec, "my-slug", "note")
    expect(out.changelog).toBe(changelog)
    expect(out.spec).toBe(spec)
  })

  test("ensures a balanced per-slug SPEC anchor without rewriting other slugs", () => {
    const spec = SPEC.replace(REGION_END, `<!-- workstream:other:start -->\nx\n<!-- workstream:other:end -->\n${REGION_END}`)
    const out = applyAutoDocs(PAGE, spec, "my-slug", "note")
    expect(out.spec).toContain(`<!-- workstream:my-slug:start --><!-- workstream:my-slug:end -->`)
    expect(out.spec).toContain("<!-- workstream:other:start -->\nx\n<!-- workstream:other:end -->")
    expect(out.spec.indexOf("workstream:my-slug")).toBeLessThan(out.spec.indexOf(REGION_END))
  })

  test("auto-archives the oldest blocks when the merged spec is over the line cap", () => {
    // 2065 filler lines + a 12-line oldest block puts the merged spec over the 2070 cap;
    // archiving that one block is what brings it back under.
    const spec =
      `# SPEC\n${"filler\n".repeat(2065)}${REGION_START}\n` +
      `<!-- workstream:old:start -->\n${"old prose\n".repeat(10)}<!-- workstream:old:end -->\n${REGION_END}\n`
    expect(spec.split("\n").length).toBeGreaterThan(2070)
    const out = applyAutoDocs(PAGE, spec, "my-slug", "note", "# Archive\n")
    expect(out.archivedSlugs).toEqual(["old"])
    expect(out.spec.split("\n").length).toBeLessThanOrEqual(2070)
    expect(out.spec).not.toContain("old prose")
    expect(out.spec).toContain("<!-- workstream:my-slug:start --><!-- workstream:my-slug:end -->")
    expect(out.archive).toContain("<!-- workstream:old:start -->")
    expect(out.archive).toContain("old prose")
  })

  test("escapes HTML in generated notes and keeps closing tags inside the page", () => {
    const out = applyAutoDocs(PAGE, SPEC, "my-slug", `a & b <c> "q" -->`)
    expect(out.changelog).toContain("a &amp; b &lt;c&gt; &quot;q&quot; --&gt;")
    expect(out.changelog.indexOf("behavior-change")).toBeLessThan(out.changelog.indexOf("</body>"))
  })
})

describe("deriveNote", () => {
  test("derives only facts from git subjects and changed paths", () => {
    const note = deriveNote("slug", ["feat: add thing", "docs: refresh stamps", "chore(coordinator): record done"], ["src/a.ts", "src/b.ts"])
    expect(note).toContain("slug")
    expect(note).toContain("2 tracked files changed")
    expect(note).toContain("commits: feat: add thing")
    expect(note).toContain("changed paths: src/a.ts, src/b.ts")
    expect(note).toContain("no manual docs editing required")
    expect(note).not.toContain("docs: refresh stamps")
    expect(note).not.toContain("chore(coordinator): record done")
  })

  test("falls back honestly when no relevant subject exists", () => {
    const note = deriveNote("slug", ["docs: refresh stamps"], [])
    expect(note).toContain("no non-docs commit subject available")
    expect(note).toContain("no tracked file change")
    expect(note).toContain("changed paths: none")
  })

  test("caps a huge note so a merge cannot grow the changelog without bound", () => {
    const subjects = Array.from({ length: 3 }, () => `feat: ${"very long subject ".repeat(20)}`)
    const paths = Array.from({ length: 40 }, (_, index) => `packages/some/deep/path/file-${index}.ts`)
    const note = deriveNote("a-very-long-slug", subjects, paths)
    expect(note.length).toBeLessThanOrEqual(NOTE_MAX)
    expect(note.endsWith("…")).toBe(true)
  })
})

test("isRelevantSubject filters mechanical docs/coordinator noise", () => {
  expect(isRelevantSubject("feat: x")).toBe(true)
  expect(isRelevantSubject("docs: refresh stamps")).toBe(false)
  expect(isRelevantSubject("docs(changelog): note")).toBe(false)
  expect(isRelevantSubject("chore(coordinator): record lease done")).toBe(false)
  expect(isRelevantSubject("merge wt/x into dev")).toBe(false)
  expect(isRelevantSubject("Merge branch x")).toBe(false)
  expect(isRelevantSubject("")).toBe(false)
})

test("hasBehaviorChange matches advancement-checklist's `behavior-change: <slug> ` marker", () => {
  expect(hasBehaviorChange("<!-- behavior-change: s — x -->", "s")).toBe(true)
  expect(hasBehaviorChange("<!-- behavior-change: s-->", "s")).toBe(false)
  expect(hasBehaviorChange("<!-- behavior-change: other — x -->", "s")).toBe(false)
})

test("insertBehaviorChange falls back to body close, then append", () => {
  expect(insertBehaviorChange("<body>x</body>", "s", "n")).toBe("<body>x<!-- behavior-change: s — n -->\n</body>")
  expect(insertBehaviorChange("plain", "s", "n")).toBe("plain\n<!-- behavior-change: s — n -->\n")
})

describe("docs-auto CLI on a temp repo", () => {
  test("writes changelog + SPEC once, factually, without committing", () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-auto-"))
    try {
      git(dir, ["init", "-q", "-b", "dev"])
      mkdirSync(join(dir, "docs"), { recursive: true })
      writeFileSync(join(dir, "docs", "changelog.html"), PAGE)
      writeFileSync(join(dir, "SPEC.md"), SPEC)
      writeFileSync(join(dir, "a.txt"), "x\n")
      git(dir, ["add", "-A"])
      git(dir, ["commit", "-q", "-m", "initial"])
      const base = git(dir, ["rev-parse", "HEAD"])
      writeFileSync(join(dir, "a.txt"), "y\n")
      git(dir, ["add", "-A"])
      git(dir, ["commit", "-q", "-m", "feat: change a"])
      execFileSync("bun", [SCRIPT, "cli-slug", base], { cwd: dir, env: GIT_ENV, encoding: "utf8" })
      const changelog = readFileSync(join(dir, "docs", "changelog.html"), "utf8")
      const spec = readFileSync(join(dir, "SPEC.md"), "utf8")
      expect(changelog).toContain("<!-- behavior-change: cli-slug —")
      expect(changelog).toContain("1 tracked file changed")
      expect(changelog).toContain("commits: feat: change a")
      expect(spec).toContain("<!-- workstream:cli-slug:start --><!-- workstream:cli-slug:end -->")
      // no commit was made by docs-auto
      expect(git(dir, ["log", "--oneline", "-1"])).toContain("feat: change a")
      // idempotent
      execFileSync("bun", [SCRIPT, "cli-slug", base], { cwd: dir, env: GIT_ENV, encoding: "utf8" })
      expect(readFileSync(join(dir, "docs", "changelog.html"), "utf8")).toBe(changelog)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a bogus base ref fails before writing instead of recording a false no-change note", () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-auto-"))
    try {
      git(dir, ["init", "-q", "-b", "dev"])
      mkdirSync(join(dir, "docs"), { recursive: true })
      writeFileSync(join(dir, "docs", "changelog.html"), PAGE)
      writeFileSync(join(dir, "SPEC.md"), SPEC)
      writeFileSync(join(dir, "a.txt"), "x\n")
      git(dir, ["add", "-A"])
      git(dir, ["commit", "-q", "-m", "initial"])
      const bogusRun = spawnSync("bun", [SCRIPT, "bogus-slug", "no-such-ref"], { cwd: dir, env: GIT_ENV, encoding: "utf8" })
      expect(bogusRun.status).toBe(1)
      expect(bogusRun.stderr).toContain("could not be resolved")
      // Nothing was written: no false factual note, no SPEC anchor.
      expect(readFileSync(join(dir, "docs", "changelog.html"), "utf8")).toBe(PAGE)
      expect(readFileSync(join(dir, "SPEC.md"), "utf8")).toBe(SPEC)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("archives the oldest SPEC blocks into the workstream archive when over the cap", () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-auto-"))
    try {
      git(dir, ["init", "-q", "-b", "dev"])
      mkdirSync(join(dir, "docs"), { recursive: true })
      mkdirSync(join(dir, "specs", "archive"), { recursive: true })
      writeFileSync(join(dir, "docs", "changelog.html"), PAGE)
      writeFileSync(join(dir, "specs", "archive", "workstreams.md"), "# Archive\n")
      const overCap =
        `# SPEC\n${"filler\n".repeat(2065)}${REGION_START}\n` +
        `<!-- workstream:old:start -->\n${"old prose\n".repeat(10)}<!-- workstream:old:end -->\n${REGION_END}\n`
      writeFileSync(join(dir, "SPEC.md"), overCap)
      git(dir, ["add", "-A"])
      git(dir, ["commit", "-q", "-m", "initial"])
      const base = git(dir, ["rev-parse", "HEAD"])
      execFileSync("bun", [SCRIPT, "cli-slug", base], { cwd: dir, env: GIT_ENV, encoding: "utf8" })
      const spec = readFileSync(join(dir, "SPEC.md"), "utf8")
      const archive = readFileSync(join(dir, "specs", "archive", "workstreams.md"), "utf8")
      expect(spec.split("\n").length).toBeLessThanOrEqual(2070)
      expect(spec).not.toContain("old prose")
      expect(spec).toContain("<!-- workstream:cli-slug:start --><!-- workstream:cli-slug:end -->")
      expect(archive).toContain("<!-- workstream:old:start -->")
      expect(archive).toContain("old prose")
      // idempotent: a second run archives nothing more
      execFileSync("bun", [SCRIPT, "cli-slug", base], { cwd: dir, env: GIT_ENV, encoding: "utf8" })
      expect(readFileSync(join(dir, "specs", "archive", "workstreams.md"), "utf8")).toBe(archive)
      expect(readFileSync(join(dir, "SPEC.md"), "utf8")).toBe(spec)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
