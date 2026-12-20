import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const SCRIPT = join(import.meta.dir, "..", "..", "packages", "coordinator", "bin", "coordinator")
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
  GIT_EDITOR: "true",
}
const git = (dir: string, args: string[]) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", "-C", dir, ...args], {
    env: { ...GIT_ENV, GIT_AUTHOR_DATE: "2026-11-02T10:00:00+00:00", GIT_COMMITTER_DATE: "2026-11-02T10:00:00+00:00" },
    encoding: "utf8",
  })
const run = (cwd: string, args: string[], extraEnv?: Record<string, string>) =>
  spawnSync(SCRIPT, args, { cwd, encoding: "utf8", env: { ...GIT_ENV, ...(extraEnv ?? {}) } })

let dir: string

/** Fresh fixture repo. `changelog` is omitted entirely when undefined. */
const setup = (changelog?: string) => {
  dir = mkdtempSync(join(tmpdir(), "coordinator-changelog-fold-"))
  git(dir, ["init", "-q", "-b", "dev"])
  writeFileSync(join(dir, "package.json"), '{"name":"fixture","scripts":{"check":"true"}}\n')
  mkdirSync(join(dir, "script", "gate"), { recursive: true })
  writeFileSync(join(dir, "script", "gate", "docs-watch.ts"), "process.exit(0)\n")
  mkdirSync(join(dir, "docs"), { recursive: true })
  if (changelog !== undefined) writeFileSync(join(dir, "docs", "changelog.html"), changelog)
  else writeFileSync(join(dir, "docs", "note.txt"), "no changelog page\n")
  mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
  writeFileSync(join(dir, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
  writeFileSync(join(dir, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}\n')
  git(dir, ["add", "-A"])
  git(dir, ["commit", "-q", "-m", "initial"])
}

const claimCommitSubmit = (slug: string, note?: string) => {
  expect(run(dir, ["claim", slug, "--agent", "t", "--paths", "src/**,.goal-loop/changelog-pending/**"]).status).toBe(0)
  const wt = join(dir, "worktree", `wt-${slug}`)
  mkdirSync(join(wt, "src"), { recursive: true })
  writeFileSync(join(wt, "src", "note.ts"), "export {}\n")
  if (note !== undefined) {
    mkdirSync(join(wt, ".goal-loop", "changelog-pending"), { recursive: true })
    writeFileSync(join(wt, ".goal-loop", "changelog-pending", `${slug}.md`), note)
  }
  git(wt, ["add", "-A"])
  git(wt, ["commit", "-q", "-m", `work for ${slug}`])
  expect(run(wt, ["submit"]).status).toBe(0)
  return wt
}

const leaseStatus = (slug: string) =>
  JSON.parse(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8")).leases[slug].status as string

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

const PAGE = "<!doctype html><html><body>\n<!-- changes:start -->\n<!-- changes:end -->\n</body></html>\n"

describe("merge-next folds pending notes inside docs/changelog.html", () => {
  test("a folded note is inserted before the closing tags, which stay last", () => {
    setup(PAGE)
    const note = "<!-- behavior-change: fold-stays-in-page -->\nsecond line of the same note\n"
    const wt = claimCommitSubmit("fold-in-page", note)
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("folded changelog pending for fold-in-page")
    const page = git(dir, ["show", "dev:docs/changelog.html"])
    expect(page).toContain("fold-stays-in-page")
    expect(page).toContain("second line of the same note")
    expect(page.trimEnd().endsWith("</body></html>")).toBe(true)
    expect(page.indexOf("fold-stays-in-page")).toBeLessThan(page.lastIndexOf("</body></html>"))
    expect(git(dir, ["ls-tree", "-r", "--name-only", "dev", "--", ".goal-loop/changelog-pending/"]).trim()).toBe("")
    expect(leaseStatus("fold-in-page")).toBe("done")
  })

  test("escapes active HTML in folded notes while preserving behavior-change comments", () => {
    setup(PAGE)
    const note = "<!-- behavior-change: fold-escapes-html -->\n<img src=x onerror=\"window.__docsXss=1\">\n<script>window.__docsXss=2</script>\n"
    const wt = claimCommitSubmit("fold-escapes-html", note)
    const mergeResult = run(wt, ["merge-next"])
    expect(mergeResult.status).toBe(0)
    const page = git(dir, ["show", "dev:docs/changelog.html"])
    expect(page).toContain("<!-- behavior-change: fold-escapes-html -->")
    expect(page).not.toContain("<img")
    expect(page).not.toContain("<script>")
    expect(page).toContain("&lt;img")
    expect(page).toContain("&lt;script&gt;")
  })

  test("rejects an unclosed comment without folding or deleting the note", () => {
    setup(PAGE)
    const note = "<!-- behavior-change: fold-unclosed\n<img src=x onerror=\"window.__docsXss=1\">\n"
    const wt = claimCommitSubmit("fold-unclosed", note)
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const mergeResult = run(wt, ["merge-next"])
    expect(mergeResult.status).toBe(1)
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    expect(git(dir, ["show", "wt/fold-unclosed:.goal-loop/changelog-pending/fold-unclosed.md"])).toContain("onerror")
    expect(leaseStatus("fold-unclosed")).toBe("submitted")
  })

  test("a missing fold marker is an explicit error and the pending note survives", () => {
    setup("<!doctype html><html>no fold marker here</html>\n")
    const wt = claimCommitSubmit("fold-no-marker", "<!-- behavior-change: must-not-be-lost -->\n")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("no fold marker")
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    expect(git(dir, ["show", "wt/fold-no-marker:.goal-loop/changelog-pending/fold-no-marker.md"])).toContain("must-not-be-lost")
    expect(leaseStatus("fold-no-marker")).toBe("submitted")
  })

  test("a looped pending note is traced as skipped, not silently continued past", () => {
    setup(PAGE)
    expect(run(dir, ["claim", "loop-note", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-loop-note")
    mkdirSync(join(wt, "src"), { recursive: true })
    writeFileSync(join(wt, "src", "note.ts"), "export {}\n")
    mkdirSync(join(wt, ".goal-loop", "changelog-pending"), { recursive: true })
    // Self-symlink: `[ -f ]` follows it and reads absent, so the fold loop used to
    // `continue` before ever reaching the symlinked-note warning.
    symlinkSync("loop-note.md", join(wt, ".goal-loop", "changelog-pending", "loop-note.md"))
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "loop note"])
    expect(run(wt, ["submit"]).status).toBe(0)
    const result = run(wt, ["merge-next"])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toContain("skipping symlinked changelog note")
    expect(leaseStatus("loop-note")).toBe("done")
  })

  test("a looped changelog-pending directory refuses instead of silently skipping the fold", () => {
    setup(PAGE)
    expect(run(dir, ["claim", "loop-pending", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-loop-pending")
    mkdirSync(join(wt, "src"), { recursive: true })
    writeFileSync(join(wt, "src", "note.ts"), "export {}\n")
    mkdirSync(join(wt, ".goal-loop"), { recursive: true })
    symlinkSync("changelog-pending", join(wt, ".goal-loop", "changelog-pending"))
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "loop pending dir"])
    // Bypass submit hygiene so this fixture reaches merge-next's looped-directory check.
    expect(run(wt, ["submit", "--no-hygiene"]).status).toBe(0)
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("changelog-pending")
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    expect(leaseStatus("loop-pending")).toBe("submitted")
  })

  test("an external pending-directory symlink refuses the merge without publishing or deleting outside files", () => {
    setup(PAGE)
    const outside = mkdtempSync(join(tmpdir(), "coordinator-changelog-outside-"))
    const secret = "SECRET_PENDING_CONTENT"
    try {
      writeFileSync(join(outside, "secret.md"), `${secret}\n`)
      const slug = "external-pending"
      expect(run(dir, ["claim", slug, "--agent", "t", "--paths", "."]).status).toBe(0)
      const wt = join(dir, "worktree", `wt-${slug}`)
      mkdirSync(join(wt, "src"), { recursive: true })
      writeFileSync(join(wt, "src", "note.ts"), "export {}\n")
      mkdirSync(join(wt, ".goal-loop"), { recursive: true })
      symlinkSync(outside, join(wt, ".goal-loop", "changelog-pending"), "dir")
      git(wt, ["add", "-A"])
      git(wt, ["commit", "-q", "-m", "external pending directory"])
      expect(run(wt, ["submit", "--no-hygiene"]).status).toBe(0)
      const devBefore = git(dir, ["rev-parse", "dev"]).trim()
      const mergeResult = run(wt, ["merge-next"])
      expect(mergeResult.status).toBe(1)
      expect(mergeResult.stderr).toContain("changelog-pending")
      expect(mergeResult.stderr).toContain("outside")
      expect(readFileSync(join(outside, "secret.md"), "utf8")).toBe(`${secret}\n`)
      expect(git(dir, ["show", "dev:docs/changelog.html"])).not.toContain(secret)
      expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
      expect(leaseStatus(slug)).toBe("submitted")
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  test("rejects an in-repo pending-directory symlink instead of folding another directory", () => {
    setup(PAGE)
    writeFileSync(join(dir, "docs", "keep.md"), "KEEP_PENDING_TARGET\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "pending target"])
    const slug = "internal-pending"
    expect(run(dir, ["claim", slug, "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", `wt-${slug}`)
    mkdirSync(join(wt, "src"), { recursive: true })
    writeFileSync(join(wt, "src", "note.ts"), "export {}\n")
    mkdirSync(join(wt, ".goal-loop"), { recursive: true })
    symlinkSync("../docs", join(wt, ".goal-loop", "changelog-pending"), "dir")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "internal pending directory symlink"])
    expect(run(wt, ["submit", "--no-hygiene"]).status).toBe(0)
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("contains a symlink")
    expect(readFileSync(join(dir, "docs", "keep.md"), "utf8")).toBe("KEEP_PENDING_TARGET\n")
    expect(git(dir, ["show", "dev:docs/changelog.html"])).not.toContain("KEEP_PENDING_TARGET")
  })

  test("refuses an absent pending path below an external symlink", () => {
    setup(PAGE)
    const outside = mkdtempSync(join(tmpdir(), "coordinator-absent-outside-"))
    try {
      const slug = "absent-external-pending"
      expect(run(dir, ["claim", slug, "--agent", "t", "--paths", "."]).status).toBe(0)
      const wt = join(dir, "worktree", `wt-${slug}`)
      mkdirSync(join(wt, "src"), { recursive: true })
      writeFileSync(join(wt, "src", "note.ts"), "export {}\n")
      rmSync(join(wt, ".goal-loop"), { recursive: true, force: true })
      symlinkSync(outside, join(wt, ".goal-loop"), "dir")
      git(wt, ["add", "-A"])
      git(wt, ["commit", "-q", "-m", "external goal-loop directory"])
      expect(run(wt, ["submit", "--no-hygiene"]).status).toBe(0)
      const result = run(wt, ["merge-next"])
      expect(result.status).toBe(1)
      expect(result.stderr).toContain("outside")
      expect(existsSync(join(outside, "changelog-pending"))).toBe(false)
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  test("a missing changelog file is an explicit error instead of creating a bare fragment", () => {
    setup(undefined)
    const wt = claimCommitSubmit("fold-no-page", "<!-- behavior-change: no page to fold into -->\n")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("docs/changelog.html is missing")
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    expect(leaseStatus("fold-no-page")).toBe("submitted")
  })

  test("an unreadable pending note refuses the merge instead of being dropped silently", () => {
    setup(PAGE)
    const wtUnreadable = claimCommitSubmit("unreadable-note", "<!-- behavior-change: must-not-be-dropped -->\n")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const realCat = spawnSync("sh", ["-c", "command -v cat"], { encoding: "utf8" }).stdout.trim()
    const catShimDir = join(dir, "cat-shim")
    mkdirSync(catShimDir, { recursive: true })
    writeFileSync(
      join(catShimDir, "cat"),
      `#!/bin/sh\ncase "$*" in *changelog-pending*) exit 1;; esac\nexec "${realCat}" "$@"\n`,
    )
    chmodSync(join(catShimDir, "cat"), 0o755)
    const unreadableEnv = { PATH: `${catShimDir}:${process.env.PATH ?? ""}` }
    const unreadableRun = run(wtUnreadable, ["merge-next"], unreadableEnv)
    expect(unreadableRun.status).toBe(1)
    expect(unreadableRun.stderr).toContain("could not read the pending changelog note")
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    expect(leaseStatus("unreadable-note")).toBe("submitted")
  })
})
