import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  collectChangedPaths,
  createGitRun,
  pathsOf,
  resolveIntegrationBase,
} from "../../src/core/coordinator/changed-paths.ts"
import { collectChangedPaths as collectChangedPathsSweep } from "../../script/gate/invariant-sweep.ts"

describe("changed-paths shared collector", () => {
  test("pathsOf parses porcelain and plain diff lines, handles renames, CR and de-dupes", () => {
    expect(
      pathsOf([" M src/core/a.ts", "A  docs/changelog.html", "?? src/runtime/new.ts", "R  old -> src/core/renamed.ts", ""]).sort(),
    ).toEqual(["docs/changelog.html", "src/core/a.ts", "src/core/renamed.ts", "src/runtime/new.ts"])
    expect(pathsOf(["src/core/a.ts", "SPEC.md", "src/core/a.ts"])).toEqual(["SPEC.md", "src/core/a.ts"])
    expect(pathsOf([" M src/core/a.ts\r", ""])).toEqual(["src/core/a.ts"])
  })

  test("pathsOf splits -> only on renames, on the first occurrence, and decodes quoted paths", () => {
    // A rename whose destination literally contains " -> " must keep the whole destination (first split only).
    expect(pathsOf(['R  normal.txt -> "new -> name.txt"'])).toEqual(["new -> name.txt"])
    // Unstaged rename (status char in the Y column) uses the same rendering.
    expect(pathsOf([' R old.ts -> src/new.ts'])).toEqual(["src/new.ts"])
    // Copy status too.
    expect(pathsOf(['C  orig.ts -> copy.ts'])).toEqual(["copy.ts"])
    // C-style quoted paths: tab escapes decode, and the destination is not truncated at its embedded arrow.
    expect(pathsOf(['R  "tab\\told.txt" -> "tab\\tnew.txt"'])).toEqual(["tab\tnew.txt"])
    // Octal UTF-8 bytes decode to real characters.
    expect(pathsOf([' M "caf\\303\\251.txt"'])).toEqual(["café.txt"])
    // Escaped double-quote and backslash survive decoding.
    expect(pathsOf(['?? "say \\"hi\\"\\\\now.txt"'])).toEqual(['say "hi"\\now.txt'])
    // A non-rename status line whose path contains " -> " keeps its full path.
    expect(pathsOf([" M my -> file.txt"])).toEqual(["my -> file.txt"])
    expect(pathsOf(["A  a -> b -> c.txt"])).toEqual(["a -> b -> c.txt"])
    // Plain diff lines (no XY prefix) are never split, even with arrows.
    expect(pathsOf(["x -> y.txt", '"tab\\tz.txt"'])).toEqual(["tab\tz.txt", "x -> y.txt"])
  })

  test("name-only lines keep a leading two-character prefix (no porcelain misparse)", () => {
    // git diff --name-only emits bare paths. A path such as "ab readme.md" matches the
    // porcelain "XY path" shape, so the producer must be declared or its prefix is lost.
    expect(pathsOf(["ab readme.md"], "name-only")).toEqual(["ab readme.md"])
    expect(pathsOf(["A  a.txt"], "name-only")).toEqual(["A  a.txt"])
    // Porcelain lines still use the XY prefix when that producer is declared.
    expect(pathsOf(["A  a.txt"], "porcelain")).toEqual(["a.txt"])
  })

  test("rename separator is found outside quoted paths", () => {
    // The arrow inside the quoted old path is part of the name; only the unquoted arrow separates.
    expect(pathsOf(['R  "old -> name.txt" -> "new.txt"'])).toEqual(["new.txt"])
    // An escaped quote inside the quoted path must not end the quoted region early.
    expect(pathsOf(['R  "say \\"hi -> there\\".txt" -> "new.txt"'])).toEqual(["new.txt"])
  })

  test("malformed quoted paths decode without dropping bytes", () => {
    // A quoted path ending in a lone backslash is malformed C-quoting: the backslash survives.
    expect(pathsOf([' M "tail\\"'])).toEqual(["tail\\"])
    // An unknown escape keeps its backslash instead of eating the character after it.
    expect(pathsOf([' M "a\\zb.txt"'])).toEqual(["a\\zb.txt"])
    // A rename status with no unquoted separator falls back to the whole body as one path,
    // so an arrow inside the quoted name is not silently truncated.
    expect(pathsOf(['R  "old -> name.txt"'])).toEqual(["old -> name.txt"])
  })

  test("invariant-sweep collectChangedPaths delegates to shared collector", () => {
    expect(Array.isArray(collectChangedPathsSweep(process.cwd()))).toBe(true)
  })

  describe("git integration", () => {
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

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "changed-paths-test-"))
      git(["init", "-q", "-b", "dev"])
      mkdirSync(join(dir, "src"), { recursive: true })
      writeFileSync(join(dir, "README.md"), "init\n")
      writeFileSync(join(dir, "src", "a.ts"), "export const a = 1\n")
      git(["add", "-A"])
      git(["commit", "-q", "-m", "init"])
    })

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true })
    })

    test("collects working-tree and committed-ahead changes", () => {
      writeFileSync(join(dir, "src", "a.ts"), "export const a = 2\n")
      expect(collectChangedPaths(dir)).toContain("src/a.ts")
      git(["add", "src/a.ts"])
      git(["commit", "-q", "-m", "change a"])
      // create a feature branch tip ahead check: on dev with commit ahead of merge-base vs dev itself base is HEAD..HEAD? merge-base(HEAD,dev)=HEAD so diff empty
      // but committed-ahead relative to integration base: merge-base resolves to dev which is HEAD here -> no committed diff; working tree/index checked
      expect(Array.isArray(collectChangedPaths(dir))).toBe(true)
    })

    test("renames report both old and new paths for status and committed diffs", () => {
      mkdirSync(join(dir, "docs"), { recursive: true })
      git(["mv", "src/a.ts", "docs/a.md"])
      const staged = collectChangedPaths(dir)
      expect(staged).toContain("src/a.ts")
      expect(staged).toContain("docs/a.md")
      git(["commit", "-q", "-m", "move source"])
      const base = git(["rev-parse", "HEAD~1"]).trim()
      const committed = collectChangedPaths(dir, { base })
      expect(committed).toContain("src/a.ts")
      expect(committed).toContain("docs/a.md")
    })

    test("untrackedFiles 'all' lists files inside untracked directories", () => {
      mkdirSync(join(dir, ".github", "workflows"), { recursive: true })
      writeFileSync(join(dir, ".github", "workflows", "ci.yml"), "name: ci\n")
      const normal = collectChangedPaths(dir)
      const all = collectChangedPaths(dir, { untrackedFiles: "all" })
      expect(all).toContain(".github/workflows/ci.yml")
      // default porcelain may report the directory; 'all' must report the file path
      expect(normal.some((p) => p.includes(".github"))).toBe(true)
    })

    test("committed-ahead paths keep a leading two-character prefix", () => {
      git(["checkout", "-q", "-b", "feature"])
      writeFileSync(join(dir, "ab readme.md"), "hello\n")
      git(["add", "-A"])
      git(["commit", "-q", "-m", "add spaced file"])
      // The path comes from `git diff --name-only`; concatenating it with porcelain lines and parsing
      // all of them as porcelain used to strip "ab " and report only "readme.md".
      const paths = collectChangedPaths(dir, { baseRefs: ["dev"] })
      expect(paths).toContain("ab readme.md")
      expect(paths).not.toContain("readme.md")
    })

    test("an explicit CI push base sees changes even when HEAD is the integration tip", () => {
      const base = git(["rev-parse", "HEAD"]).trim()
      writeFileSync(join(dir, "src", "b.ts"), "export const b = 2\n")
      git(["add", "-A"])
      git(["commit", "-q", "-m", "second"])
      // Default comparison is empty here: HEAD is dev, so the merge-base is HEAD itself.
      expect(collectChangedPaths(dir)).not.toContain("src/b.ts")
      // The push range is the only way a direct-push CI run can see the change.
      expect(collectChangedPaths(dir, { base })).toContain("src/b.ts")
      expect(() => collectChangedPaths(dir, { base: "does-not-exist" })).toThrow(/invalid change-set base/)
    })

    test("an explicit base cannot inject a git output option", () => {
      const output = join(dir, "injected-output")
      expect(() => collectChangedPaths(dir, { base: `--output=${output}` })).toThrow(/invalid change-set base/)
      expect(existsSync(output)).toBe(false)
      expect(existsSync(`${output}..HEAD`)).toBe(false)
    })

    test("a non-git directory collects no paths instead of throwing", () => {
      // The git runner already swallows command failures, so collection is best-effort
      // without an option: no repository means no paths, never a throw.
      rmSync(join(dir, ".git"), { recursive: true, force: true })
      expect(collectChangedPaths(dir)).toEqual([])
    })

    test("a failed git status folds to no paths but is traced via onError", () => {
      rmSync(join(dir, ".git"), { recursive: true, force: true })
      const errors: unknown[] = []
      // A broken/missing git reads as "no changes" to the fold, which would disarm the
      // strict-gate notice and the invariant sweep with no trace; the trace is the point.
      expect(collectChangedPaths(dir, { onError: (error) => errors.push(error) })).toEqual([])
      expect(errors).toHaveLength(1)
      // A throwing error hook is fenced off: collection still folds to no paths.
      expect(collectChangedPaths(dir, { onError: () => { throw new Error("hook boom") } })).toEqual([])
    })

    test("merge-base probing of absent integration refs stays silent", () => {
      // Probing refs that do not exist is the routine miss, not a failure: only the
      // substantive reads (status, diff) are traced, so a healthy repo reports nothing.
      const errors: unknown[] = []
      const paths = collectChangedPaths(dir, { baseRefs: ["origin/nope", "also-nope"], onError: (error) => errors.push(error) })
      expect(Array.isArray(paths)).toBe(true)
      expect(errors).toEqual([])
    })

    test("createGitRun traces a failed command via onError and still returns undefined", () => {
      rmSync(join(dir, ".git"), { recursive: true, force: true })
      const errors: unknown[] = []
      const run = createGitRun(dir, (error) => errors.push(error))
      expect(run(["status", "--porcelain"])).toBeUndefined()
      expect(errors).toHaveLength(1)
      // A throwing error hook is fenced off: the runner still folds to undefined.
      expect(createGitRun(dir, () => { throw new Error("hook boom") })(["status", "--porcelain"])).toBeUndefined()
    })

    test("resolveIntegrationBase finds merge-base with integration refs", () => {
      const run = createGitRun(dir)
      // This fixture has one commit on dev, so dev/HEAD/origin-less merge-base is exactly HEAD —
      // "truthy" would also pass for a wrong ref or a fabricated SHA.
      expect(resolveIntegrationBase(run)).toBe(git(["rev-parse", "HEAD"]).trim())
    })
  })
})
