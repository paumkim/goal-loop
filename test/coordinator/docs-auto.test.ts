/** docs-auto: pipeline-owned changelog + SPEC anchor generation for coordinator merges. */
import { describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { REGION_END, REGION_START } from "../../script/diag/spec-anchors.ts"
import { applyAutoDocs, CHANGELOG_ARCHIVE_THRESHOLD, CHANGELOG_KEEP, deriveNote, foldOrphanSpecNotes, hasBehaviorChange, insertBehaviorChange, isRelevantSubject, NOTE_MAX, resolvePendingMarker, rotateChangelogNotes, specPendingNotePath } from "../../script/gate/docs-auto.ts"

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

const noteLine = (slug: string, body = "body"): string => `<!-- behavior-change: ${slug} — ${body} -->`
const notes = (count: number): string[] => Array.from({ length: count }, (_, i) => noteLine(`n${String(i).padStart(3, "0")}`))
const pageWithNotes = (lines: readonly string[]): string =>
  `<!doctype html><html><body>\n${lines.join("\n")}\n<!-- changes:start -->\n<!-- changes:end -->\n</body></html>\n`
const countNotes = (text: string): number => text.split("\n").filter((line) => line.startsWith("<!-- behavior-change:")).length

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

  test("folds a pending spec note into the slug anchor without hand-editing SPEC.md", () => {
    expect(specPendingNotePath("my-slug")).toBe(".goal-loop/spec-pending/my-slug.md")
    const out = applyAutoDocs(PAGE, SPEC, "my-slug", "note", "", "### my-slug — did the thing.\n\nEvidence: tests.")
    expect(out.spec).toContain("<!-- workstream:my-slug:start -->\n\n### my-slug — did the thing.\n\nEvidence: tests.\n<!-- workstream:my-slug:end -->")
    expect(out.spec.indexOf("workstream:my-slug")).toBeLessThan(out.spec.indexOf(REGION_END))
  })

  test("a blank pending spec note never blanks agent-authored anchor prose", () => {
    const spec = SPEC.replace(REGION_END, `<!-- workstream:my-slug:start -->\n### prose\n<!-- workstream:my-slug:end -->\n${REGION_END}`)
    expect(applyAutoDocs(PAGE, spec, "my-slug", "note", "", "  \n").spec).toBe(spec)
    expect(applyAutoDocs(PAGE, spec, "my-slug", "note", "").spec).toBe(spec)
  })

  test("escapes HTML in generated notes and keeps closing tags inside the page", () => {
    const out = applyAutoDocs(PAGE, SPEC, "my-slug", `a & b <c> "q" -->`)
    expect(out.changelog).toContain("a &amp; b &lt;c&gt; &quot;q&quot; --&gt;")
    expect(out.changelog.indexOf("behavior-change")).toBeLessThan(out.changelog.indexOf("</body>"))
  })
})

describe("resolvePendingMarker", () => {
  test("a pending placeholder's text becomes the note when no real note exists", () => {
    const changelog = `${PAGE}\n<!-- pending:my-slug — hand written note -->\n`
    const resolved = resolvePendingMarker(changelog, "my-slug")
    expect(resolved.html).not.toContain("pending:")
    expect(resolved.note).toBe("hand written note")
    const out = applyAutoDocs(changelog, SPEC, "my-slug", "derived")
    expect(out.changelog).toContain("<!-- behavior-change: my-slug — hand written note -->")
    expect(out.changelog).not.toContain("derived")
    expect(out.changelog).not.toContain("pending:")
  })

  test("a real note supersedes the placeholder; other slugs' markers stay", () => {
    const changelog = `${PAGE}\n<!-- pending:my-slug -->\n<!-- pending:other-slug — other note -->\n`
    const out = applyAutoDocs(changelog, SPEC, "my-slug", "note")
    expect(out.changelog).not.toContain("pending:my-slug")
    expect(out.changelog).toContain("<!-- pending:other-slug — other note -->")
    expect(out.changelog).toContain("<!-- behavior-change: my-slug — note -->")
  })

  test("a bare marker falls back to the derived note", () => {
    const out = applyAutoDocs(`${PAGE}\n<!-- pending:my-slug-->\n`, SPEC, "my-slug", "derived")
    expect(out.changelog).toContain("<!-- behavior-change: my-slug — derived -->")
    expect(out.changelog).not.toContain("pending:")
  })

  test("a marker whose slug only shares a prefix is not touched", () => {
    const changelog = `${PAGE}\n<!-- pending:my-slug-extra — keep me -->\n`
    const out = applyAutoDocs(changelog, SPEC, "my-slug", "note")
    expect(out.changelog).toContain("<!-- pending:my-slug-extra — keep me -->")
  })
})

describe("foldOrphanSpecNotes", () => {
  test("folds each note into its own anchor", () => {
    const out = foldOrphanSpecNotes(SPEC, [
      { slug: "a-note", content: "### a.\n" },
      { slug: "b-note", content: "### b.\n" },
    ])
    expect(out.folded).toEqual(["a-note", "b-note"])
    expect(out.spec).toContain("<!-- workstream:a-note:start -->### a.<!-- workstream:a-note:end -->")
    expect(out.spec).toContain("<!-- workstream:b-note:start -->### b.<!-- workstream:b-note:end -->")
    // The whole fold stays inside the writable region.
    expect(out.spec.indexOf("workstream:b-note")).toBeLessThan(out.spec.indexOf(REGION_END))
  })

  test("keeps existing prose and appends the note after it", () => {
    const spec = SPEC.replace(REGION_END, `<!-- workstream:x:start -->hand prose<!-- workstream:x:end -->\n${REGION_END}`)
    const out = foldOrphanSpecNotes(spec, [{ slug: "x", content: "### note.\n" }])
    expect(out.folded).toEqual(["x"])
    expect(out.spec).toContain("hand prose")
    expect(out.spec).toContain("### note.")
    expect(out.spec.indexOf("hand prose")).toBeLessThan(out.spec.indexOf("### note."))
  })

  test("skips blank, invalid and unbalanced notes instead of losing them", () => {
    const spec = SPEC.replace(REGION_END, `<!-- workstream:broken:start -->\n${REGION_END}`)
    const out = foldOrphanSpecNotes(spec, [
      { slug: "blank", content: "  \n" },
      { slug: "bad slug", content: "x\n" },
      { slug: "broken", content: "x\n" },
    ])
    expect(out.folded).toEqual([])
    expect(out.spec).toBe(spec)
  })
})

describe("rotateChangelogNotes", () => {
  test("at the threshold nothing moves; one over rotates the oldest notes down to KEEP", () => {
    const atCap = pageWithNotes(notes(CHANGELOG_ARCHIVE_THRESHOLD))
    expect(rotateChangelogNotes(atCap, "ARCHIVE")).toEqual({ changelog: atCap, archive: "ARCHIVE", movedSlugs: [] })

    const out = rotateChangelogNotes(pageWithNotes(notes(CHANGELOG_ARCHIVE_THRESHOLD + 1)), "ARCHIVE")
    expect(out.movedSlugs.length).toBe(CHANGELOG_ARCHIVE_THRESHOLD + 1 - CHANGELOG_KEEP)
    expect(countNotes(out.changelog)).toBe(CHANGELOG_KEEP)
    // Newest stay live in order; the oldest move to the archive in order, after its history.
    expect(out.changelog).not.toContain("behavior-change: n000 ")
    expect(out.changelog).toContain("behavior-change: n080 ")
    expect(out.changelog.indexOf("behavior-change: n041 ")).toBeLessThan(out.changelog.indexOf("behavior-change: n080 "))
    expect(out.archive).toBe(`ARCHIVE\n${notes(CHANGELOG_ARCHIVE_THRESHOLD + 1 - CHANGELOG_KEEP).join("\n")}\n`)
    expect(out.changelog).toContain("<!-- changes:start -->")
  })

  test("a slug whose notes straddle the cut stays live whole, never in both files", () => {
    const lines = notes(CHANGELOG_ARCHIVE_THRESHOLD + 1)
    const cut = lines.length - CHANGELOG_KEEP
    // One note just below the cut and one just above it, both for the same slug.
    lines[cut - 1] = "<!-- behavior-change: straddler — older -->"
    lines[cut] = "<!-- behavior-change: straddler — newer -->"
    const out = rotateChangelogNotes(pageWithNotes(lines), "")
    expect(out.changelog).toContain("straddler — older")
    expect(out.changelog).toContain("straddler — newer")
    expect(out.archive).not.toContain("straddler")
    expect(out.movedSlugs).not.toContain("straddler")
    expect(countNotes(out.changelog)).toBe(CHANGELOG_KEEP + 1)
  })

  test("moves a multi-line note whole and never splits it", () => {
    const lines = notes(CHANGELOG_ARCHIVE_THRESHOLD + 1)
    lines[3] = "<!-- behavior-change: multiline — first line\nsecond line\n-->"
    const out = rotateChangelogNotes(pageWithNotes(lines), "")
    expect(out.archive).toContain("second line")
    expect(out.changelog).not.toContain("second line")
    expect(out.movedSlugs).toContain("multiline")
  })

  test("an unclosed note stays one line and never swallows the page", () => {
    const lines = notes(CHANGELOG_ARCHIVE_THRESHOLD + 1)
    lines[2] = "<!-- behavior-change: broken — no closing marker"
    const out = rotateChangelogNotes(pageWithNotes(lines), "")
    expect(out.archive).toContain("behavior-change: broken ")
    expect(out.changelog).toContain("<!-- changes:start -->")
    expect(out.changelog).toContain("behavior-change: n080 ")
  })

  test("the merging slug is never rotated out, so its declaration stays readable", () => {
    const lines = notes(CHANGELOG_ARCHIVE_THRESHOLD + 1)
    // Oldest note belongs to the slug being merged: the cut would move it without the keep.
    lines[0] = "<!-- behavior-change: merging-slug — the declaration under review -->"
    const out = rotateChangelogNotes(pageWithNotes(lines), "", "merging-slug")
    expect(out.changelog).toContain("behavior-change: merging-slug ")
    expect(out.archive).not.toContain("merging-slug")
    expect(out.movedSlugs).not.toContain("merging-slug")
    expect(out.movedSlugs.length).toBe(CHANGELOG_ARCHIVE_THRESHOLD + 1 - CHANGELOG_KEEP - 1)
    // Without the keep it moves as the oldest note, which is the failure the merge gate reports.
    expect(rotateChangelogNotes(pageWithNotes(lines), "").movedSlugs).toContain("merging-slug")
  })

  test("is idempotent: a rotated page is below the threshold on the next run", () => {
    const first = rotateChangelogNotes(pageWithNotes(notes(CHANGELOG_ARCHIVE_THRESHOLD + 1)), "ARCHIVE")
    expect(rotateChangelogNotes(first.changelog, first.archive)).toEqual({
      changelog: first.changelog,
      archive: first.archive,
      movedSlugs: [],
    })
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

  test("a deleted path counts toward the total but is not shown in the note", () => {
    // The note lands in docs/changelog.html, where docs-line-refs fails on any cited src/…
    // path that no longer exists; a lease that deletes a file must not mint a failing citation.
    const note = deriveNote("slug", ["feat: retire constants"], ["src/core/foundation/constants.ts", "src/a.ts"], ["src/a.ts"])
    expect(note).toContain("2 tracked files changed")
    expect(note).toContain("changed paths: src/a.ts")
    expect(note).not.toContain("constants.ts")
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

  test("folds a committed spec-pending note into SPEC.md and deletes the pending file", () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-auto-"))
    try {
      git(dir, ["init", "-q", "-b", "dev"])
      mkdirSync(join(dir, "docs"), { recursive: true })
      mkdirSync(join(dir, ".goal-loop", "spec-pending"), { recursive: true })
      writeFileSync(join(dir, "docs", "changelog.html"), PAGE)
      writeFileSync(join(dir, "SPEC.md"), SPEC)
      writeFileSync(join(dir, ".goal-loop", "spec-pending", "cli-slug.md"), "### cli-slug — folded, not hand-edited.\n")
      git(dir, ["add", "-A"])
      git(dir, ["commit", "-q", "-m", "initial"])
      const base = git(dir, ["rev-parse", "HEAD"])
      const run = spawnSync("bun", [SCRIPT, "cli-slug", base], { cwd: dir, env: GIT_ENV, encoding: "utf8" })
      expect(run.status).toBe(0)
      expect(run.stdout).toContain("folded spec-pending note for cli-slug")
      expect(readFileSync(join(dir, "SPEC.md"), "utf8")).toContain("### cli-slug — folded, not hand-edited.")
      expect(() => readFileSync(join(dir, ".goal-loop", "spec-pending", "cli-slug.md"), "utf8")).toThrow()
      // The deletion must be visible to git as a tracked deletion: merge-next stages
      // `.goal-loop/spec-pending` to commit it with the folded SPEC.md. When the first
      // landing ran an older coordinator without that pathspec, the folded note stayed
      // tracked on dev forever (content in SPEC.md, file never removed).
      expect(git(dir, ["status", "--porcelain"])).toContain("D .goal-loop/spec-pending/cli-slug.md")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("refuses an external spec-pending directory symlink without changing docs or outside files", () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-auto-"))
    const outside = mkdtempSync(join(tmpdir(), "docs-auto-outside-"))
    try {
      git(dir, ["init", "-q", "-b", "dev"])
      mkdirSync(join(dir, "docs"), { recursive: true })
      mkdirSync(join(dir, ".goal-loop"), { recursive: true })
      writeFileSync(join(dir, "docs", "changelog.html"), PAGE)
      writeFileSync(join(dir, "SPEC.md"), SPEC)
      const secret = "SECRET_SPEC_PENDING_CONTENT"
      writeFileSync(join(outside, "cli-slug.md"), `${secret}\n`)
      symlinkSync(outside, join(dir, ".goal-loop", "spec-pending"), "dir")
      git(dir, ["add", "-A"])
      git(dir, ["commit", "-q", "-m", "initial"])
      const base = git(dir, ["rev-parse", "HEAD"])
      const run = spawnSync("bun", [SCRIPT, "cli-slug", base], { cwd: dir, env: GIT_ENV, encoding: "utf8" })
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain("outside the repository")
      expect(readFileSync(join(outside, "cli-slug.md"), "utf8")).toBe(`${secret}\n`)
      expect(readFileSync(join(dir, "docs", "changelog.html"), "utf8")).toBe(PAGE)
      expect(readFileSync(join(dir, "SPEC.md"), "utf8")).toBe(SPEC)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })

  test("refuses an orphaned spec-pending symlink that escapes before folding or unlinking", () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-auto-"))
    const outside = mkdtempSync(join(tmpdir(), "docs-auto-outside-"))
    try {
      git(dir, ["init", "-q", "-b", "dev"])
      mkdirSync(join(dir, "docs"), { recursive: true })
      mkdirSync(join(dir, ".goal-loop", "spec-pending"), { recursive: true })
      writeFileSync(join(dir, "docs", "changelog.html"), PAGE)
      writeFileSync(join(dir, "SPEC.md"), SPEC)
      writeFileSync(join(dir, ".goal-loop", "spec-pending", "cli-slug.md"), "### mine.\n")
      const secret = "SECRET_ORPHAN_CONTENT"
      writeFileSync(join(outside, "other-slug.md"), `${secret}\n`)
      symlinkSync(join(outside, "other-slug.md"), join(dir, ".goal-loop", "spec-pending", "other-slug.md"))
      git(dir, ["add", "-A"])
      git(dir, ["commit", "-q", "-m", "initial"])
      const base = git(dir, ["rev-parse", "HEAD"])
      const run = spawnSync("bun", [SCRIPT, "cli-slug", base], { cwd: dir, env: GIT_ENV, encoding: "utf8" })
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain("outside the repository")
      expect(readFileSync(join(outside, "other-slug.md"), "utf8")).toBe(`${secret}\n`)
      expect(readFileSync(join(dir, "docs", "changelog.html"), "utf8")).toBe(PAGE)
      expect(readFileSync(join(dir, "SPEC.md"), "utf8")).toBe(SPEC)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })

  test("drains orphaned committed notes into their own anchors, leaving an uncommitted one alone", () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-auto-"))
    try {
      git(dir, ["init", "-q", "-b", "dev"])
      mkdirSync(join(dir, "docs"), { recursive: true })
      mkdirSync(join(dir, ".goal-loop", "spec-pending"), { recursive: true })
      writeFileSync(join(dir, "docs", "changelog.html"), PAGE)
      writeFileSync(join(dir, "SPEC.md"), SPEC)
      writeFileSync(join(dir, ".goal-loop", "spec-pending", "cli-slug.md"), "### mine.\n")
      writeFileSync(join(dir, ".goal-loop", "spec-pending", "other-slug.md"), "### orphaned.\n")
      git(dir, ["add", "-A"])
      git(dir, ["commit", "-q", "-m", "initial"])
      const base = git(dir, ["rev-parse", "HEAD"])
      // Written after the commit: not tracked, so no merge will ever fold it and
      // docs-auto must not delete someone's uncommitted note.
      writeFileSync(join(dir, ".goal-loop", "spec-pending", "stray.md"), "### stray.\n")
      const run = spawnSync("bun", [SCRIPT, "cli-slug", base], { cwd: dir, env: GIT_ENV, encoding: "utf8" })
      expect(run.status).toBe(0)
      expect(run.stdout).toContain("folded orphan spec-pending note for other-slug")
      const spec = readFileSync(join(dir, "SPEC.md"), "utf8")
      expect(spec).toContain("<!-- workstream:cli-slug:start -->### mine.<!-- workstream:cli-slug:end -->")
      expect(spec).toContain("<!-- workstream:other-slug:start -->### orphaned.<!-- workstream:other-slug:end -->")
      expect(() => readFileSync(join(dir, ".goal-loop", "spec-pending", "other-slug.md"), "utf8")).toThrow()
      expect(readFileSync(join(dir, ".goal-loop", "spec-pending", "stray.md"), "utf8")).toBe("### stray.\n")
      const status = git(dir, ["status", "--porcelain"])
      expect(status).toContain("D .goal-loop/spec-pending/cli-slug.md")
      expect(status).toContain("D .goal-loop/spec-pending/other-slug.md")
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

  test("archives the oldest SPEC blocks when specs/archive/ does not exist yet", () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-auto-"))
    try {
      git(dir, ["init", "-q", "-b", "dev"])
      mkdirSync(join(dir, "docs"), { recursive: true })
      // No specs/archive/ directory and no archive file: the first rotation creates its home,
      // exactly like the changelog archive below it (the write used to die with a raw ENOENT
      // before the SPEC write, so the promised automatic archiving never landed).
      writeFileSync(join(dir, "docs", "changelog.html"), PAGE)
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
      expect(archive).toContain("<!-- workstream:old:start -->")
      expect(archive).toContain("old prose")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("rotates the live changelog into its archive when over the threshold", () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-auto-"))
    try {
      git(dir, ["init", "-q", "-b", "dev"])
      mkdirSync(join(dir, "docs"), { recursive: true })
      mkdirSync(join(dir, "specs", "archive"), { recursive: true })
      writeFileSync(join(dir, "docs", "changelog.html"), pageWithNotes(notes(CHANGELOG_ARCHIVE_THRESHOLD)))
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
      const archive = readFileSync(join(dir, "specs", "archive", "changelog-behavior-changes.html"), "utf8")
      expect(countNotes(changelog)).toBe(CHANGELOG_KEEP)
      expect(changelog).toContain("behavior-change: cli-slug ")
      // The archive did not exist: the first rotation creates it with the moved notes.
      expect(archive).toContain("behavior-change: n000 ")
      expect(archive).toContain("behavior-change: n040 ")
      expect(changelog).not.toContain("behavior-change: n000 ")
      // idempotent: a second run moves nothing more
      execFileSync("bun", [SCRIPT, "cli-slug", base], { cwd: dir, env: GIT_ENV, encoding: "utf8" })
      expect(readFileSync(join(dir, "docs", "changelog.html"), "utf8")).toBe(changelog)
      expect(readFileSync(join(dir, "specs", "archive", "changelog-behavior-changes.html"), "utf8")).toBe(archive)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
