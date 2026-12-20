import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadState } from "../../script/gate/docs-watch.ts"

const SCRIPT = join(import.meta.dir, "..", "..", "script", "gate", "docs-watch.ts")

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
}

let dir: string

const git = (args: string[], date?: string) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd: dir,
    env: date ? { ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : GIT_ENV,
    encoding: "utf8",
  })

const run = (cmd: string) =>
  spawnSync("bun", [SCRIPT, cmd], { cwd: dir, encoding: "utf8", env: GIT_ENV })

const page = (stamp: string) =>
  `<!doctype html><html><body><p>content</p><footer>Last updated: <span class="stamp">${stamp}</span></footer></body></html>\n`

const changelog = `<!doctype html><html><body>
<table><tbody>
<!-- changes:start -->
<!-- changes:end -->
</tbody></table>
<footer>Last updated: <span class="stamp">1999-01-01 00:00 UTC</span></footer>
</body></html>
`

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "docs-watch-test-"))
  git(["init", "-q", "-b", "dev"])
  mkdirSync(join(dir, "docs"), { recursive: true })
  writeFileSync(join(dir, "docs", "page.html"), page("1999-01-01 00:00 UTC"))
  writeFileSync(join(dir, "docs", "changelog.html"), changelog)
  git(["add", "-A"])
  git(["commit", "-q", "-m", "initial docs"], "2026-11-01T10:00:00+00:00")
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe("docs-watch check", () => {
  test("fails when a stamp trails the last content commit", () => {
    const result = run("check")
    expect(result.status).toBe(1)
    const out = `${result.stdout}\n${result.stderr}`
    expect(out).toContain("docs freshness check failed")
    expect(out).toContain("docs/page.html")
  })

  test("fails on a link that escapes the docs root, passes once it points inside the site", () => {
    expect(run("once").status).toBe(0)
    git(["add", "-A"])
    git(["commit", "-q", "-m", "docs: refresh stamps and changelog"], "2026-11-02T10:00:00+00:00")
    expect(run("check").status).toBe(0)

    const html = readFileSync(join(dir, "docs", "page.html"), "utf8")
    writeFileSync(join(dir, "docs", "page.html"), html.replace("<p>content</p>", `<p><a href="../LICENSE">MIT</a></p>`))
    const bad = run("check")
    expect(bad.status).toBe(1)
    const out = `${bad.stdout}\n${bad.stderr}`
    expect(out).toContain("docs link check failed")
    expect(out).toContain("../LICENSE")

    writeFileSync(
      join(dir, "docs", "page.html"),
      html.replace("<p>content</p>", `<p><a href="https://github.com/paumkim/goal-loop/blob/main/LICENSE">MIT</a></p>`),
    )
    expect(run("check").status).toBe(0)
  })

  test("fails on a dot-segment link that escapes docs even when the outside file exists", () => {
    expect(run("once").status).toBe(0)
    git(["add", "-A"])
    git(["commit", "-q", "-m", "docs: refresh stamps and changelog"], "2026-11-02T10:00:00+00:00")
    writeFileSync(join(dir, "LICENSE"), "MIT")
    const html = readFileSync(join(dir, "docs", "page.html"), "utf8")
    writeFileSync(join(dir, "docs", "page.html"), html.replace("<p>content</p>", `<p><a href="./../LICENSE">MIT</a></p>`))
    const checkResult = run("check")
    expect(checkResult.status).toBe(1)
    const out = `${checkResult.stdout}\n${checkResult.stderr}`
    expect(out).toContain("docs link check failed")
    expect(out).toContain("./../LICENSE")
  })

  test("fails on a relative link to a missing page inside the docs root, passes once it points at a real page", () => {
    expect(run("once").status).toBe(0)
    git(["add", "-A"])
    git(["commit", "-q", "-m", "docs: refresh stamps and changelog"], "2026-11-02T10:00:00+00:00")
    expect(run("check").status).toBe(0)

    const html = readFileSync(join(dir, "docs", "page.html"), "utf8")
    writeFileSync(join(dir, "docs", "page.html"), html.replace("<p>content</p>", `<p><a href="missing.html#anchor">gone</a></p>`))
    const bad = run("check")
    expect(bad.status).toBe(1)
    const out = `${bad.stdout}\n${bad.stderr}`
    expect(out).toContain("docs link check failed")
    expect(out).toContain("missing.html#anchor")

    // Anchors, external URLs and query strings never resolve against the docs tree.
    writeFileSync(
      join(dir, "docs", "page.html"),
      html.replace(
        "<p>content</p>",
        `<p><a href="#top">top</a> <a href="https://example.com/x">out</a> <a href="changelog.html?plain">plain</a></p>`,
      ),
    )
    expect(run("check").status).toBe(0)
  })

  test("passes after a restamp refresh commit, then fails again on a content change", () => {
    // Regenerate stamps + changelog from history and commit as the refresh commit.
    expect(run("once").status).toBe(0)
    git(["add", "-A"])
    git(["commit", "-q", "-m", "docs: refresh stamps and changelog"], "2026-11-02T10:00:00+00:00")
    const fresh = run("check")
    expect(fresh.status).toBe(0)
    expect(`${fresh.stdout}`).toContain("docs freshness check passed")

    // A docs content change without a restamp must fail the gate again.
    writeFileSync(join(dir, "docs", "page.html"), page(readFileSync(join(dir, "docs", "page.html"), "utf8").match(/<span class="stamp">([^<]*)<\/span>/)![1] as string).replace("content", "content edited"))
    git(["add", "-A"])
    git(["commit", "-q", "-m", "docs: edit page"], "2026-11-03T10:00:00+00:00")
    const stale = run("check")
    expect(stale.status).toBe(1)
    const out = `${stale.stdout}\n${stale.stderr}`
    expect(out).toContain("docs/page.html")
    expect(out).toContain("docs/changelog.html")

    // Restamp again; the gate goes green.
    expect(run("once").status).toBe(0)
    git(["add", "-A"])
    git(["commit", "-q", "-m", "docs: refresh stamps and changelog"], "2026-11-04T10:00:00+00:00")
    expect(run("check").status).toBe(0)
  })

  test("fails on a duplicate footer or raw prose after </html>, passes once fixed", () => {
    expect(run("once").status).toBe(0)
    git(["add", "-A"])
    git(["commit", "-q", "-m", "docs: refresh stamps and changelog"], "2026-11-02T10:00:00+00:00")
    const original = readFileSync(join(dir, "docs", "page.html"), "utf8")

    writeFileSync(join(dir, "docs", "page.html"), original.replace("</footer>", "</footer><footer>second</footer>"))
    const dup = run("check")
    expect(dup.status).toBe(1)
    expect(`${dup.stdout}\n${dup.stderr}`).toContain("docs page structure check failed")

    writeFileSync(join(dir, "docs", "page.html"), `${original}\nstray prose line\n`)
    const prose = run("check")
    expect(prose.status).toBe(1)
    expect(`${prose.stdout}\n${prose.stderr}`).toContain("non-comment content after </html>")

    writeFileSync(join(dir, "docs", "page.html"), `${original}\n<!-- behavior-change: ok -->\n`)
    expect(run("check").status).toBe(0)
  })

  test("the refresh commit itself does not trip the anchor", () => {
    expect(run("once").status).toBe(0)
    git(["add", "-A"])
    git(["commit", "-q", "-m", "docs: refresh stamps and changelog"], "2026-11-02T10:00:00+00:00")
    // Stamp must reflect the initial docs commit (2026-11-01), not the refresh commit.
    const html = readFileSync(join(dir, "docs", "page.html"), "utf8")
    expect(html).toContain("2026-11-01 10:00 UTC")
    // Re-running the check in a clean tree passes.
    expect(run("check").status).toBe(0)
  })
})

describe("docs-watch in an empty repository (zero commits)", () => {
  test("once completes instead of crashing mid-scan; state is written and stamps become unknown", () => {
    const empty = mkdtempSync(join(tmpdir(), "docs-watch-empty-test-"))
    try {
      execFileSync("git", ["init", "-q", "-b", "dev"], { cwd: empty, env: GIT_ENV })
      mkdirSync(join(empty, "docs"), { recursive: true })
      writeFileSync(join(empty, "docs", "page.html"), page("1999-01-01 00:00 UTC"))
      writeFileSync(join(empty, "docs", "changelog.html"), changelog)
      const result = spawnSync("bun", [SCRIPT, "once"], { cwd: empty, encoding: "utf8", env: GIT_ENV })
      expect(result.status).toBe(0)
      expect(`${result.stderr}`).not.toContain("Command failed")
      // the scan completed: state file written, changelog re-rendered, stamp degraded to the sentinel
      expect(readdirSync(empty)).toContain(".docs-watch-state.json")
      expect(readFileSync(join(empty, "docs", "page.html"), "utf8")).toContain("unknown")
      // a second once run does not duplicate the baseline log line
      const again = spawnSync("bun", [SCRIPT, "once"], { cwd: empty, encoding: "utf8", env: GIT_ENV })
      expect(again.status).toBe(0)
      const logLines = readFileSync(join(empty, ".docs-watch.log"), "utf8").trim().split("\n")
      expect(logLines.filter((l) => l.includes("baseline")).length).toBeLessThanOrEqual(1)
      // and check does not crash with a stack trace
      const check = spawnSync("bun", [SCRIPT, "check"], { cwd: empty, encoding: "utf8", env: GIT_ENV })
      expect(check.status === 0 || check.status === 1).toBe(true)
      expect(`${check.stderr}${check.stdout}`).not.toContain("node:child_process")
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  })
})

describe("docs-watch in a repository with no docs/ directory", () => {
  test("check reports the missing changelog instead of crashing; once completes and never duplicates baseline", () => {
    const bare = mkdtempSync(join(tmpdir(), "docs-watch-nodocs-test-"))
    try {
      execFileSync("git", ["init", "-q", "-b", "dev"], { cwd: bare, env: GIT_ENV })
      writeFileSync(join(bare, "README.md"), "# bare\n")
      execFileSync("git", ["add", "-A"], { cwd: bare, env: GIT_ENV })
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "initial"], { cwd: bare, env: GIT_ENV })
      const check = spawnSync("bun", [SCRIPT, "check"], { cwd: bare, encoding: "utf8", env: GIT_ENV })
      expect(check.status).toBe(1)
      const out = `${check.stdout}\n${check.stderr}`
      expect(out).toContain("docs/changelog.html is missing")
      expect(out).not.toContain("ENOENT")
      expect(out).not.toContain("    at ")
      for (let i = 0; i < 2; i++) {
        const once = spawnSync("bun", [SCRIPT, "once"], { cwd: bare, encoding: "utf8", env: GIT_ENV })
        expect(once.status).toBe(0)
      }
      expect(readdirSync(bare)).toContain(".docs-watch-state.json")
      const logLines = readFileSync(join(bare, ".docs-watch.log"), "utf8").trim().split("\n")
      expect(logLines.filter((l) => l.includes("baseline")).length).toBe(1)
    } finally {
      rmSync(bare, { recursive: true, force: true })
    }
  })
})

describe("docs-watch state shape guards", () => {
  const stateFile = () => join(dir, ".docs-watch-state.json")
  const withCapturedErrors = (fn: () => Record<string, string>): { value: Record<string, string>; errors: string } => {
    const original = console.error
    const lines: string[] = []
    console.error = (...args: unknown[]) => lines.push(args.map(String).join(" "))
    try {
      return { value: fn(), errors: lines.join("\n") }
    } finally {
      console.error = original
    }
  }

  test("absent and valid state load silently", () => {
    expect(withCapturedErrors(() => loadState(dir))).toEqual({ value: {}, errors: "" })
    writeFileSync(stateFile(), JSON.stringify({ "docs/page.html": "1:2" }))
    expect(withCapturedErrors(() => loadState(dir))).toEqual({ value: { "docs/page.html": "1:2" }, errors: "" })
  })

  test("unparseable state falls back to a {} baseline with a warning, never a crash", () => {
    writeFileSync(stateFile(), "{not json")
    const { value, errors } = withCapturedErrors(() => loadState(dir))
    expect(value).toEqual({})
    expect(errors).toContain("could not parse")
    expect(errors).toContain("falling back to {} baseline")
  })

  test("invalid-shape state (array root or non-string values) falls back with a warning", () => {
    writeFileSync(stateFile(), JSON.stringify(["a"]))
    const arrayRoot = withCapturedErrors(() => loadState(dir))
    expect(arrayRoot.value).toEqual({})
    expect(arrayRoot.errors).toContain("invalid shape")
    writeFileSync(stateFile(), JSON.stringify({ "docs/page.html": 42 }))
    const badValues = withCapturedErrors(() => loadState(dir))
    expect(badValues.value).toEqual({})
    expect(badValues.errors).toContain("invalid shape")
  })

  test("a scan with corrupt state completes and warns instead of crashing", () => {
    writeFileSync(stateFile(), "{not json")
    const result = run("once")
    expect(result.status).toBe(0)
    expect(`${result.stderr}`).toContain("could not parse")
    // The scan rewrote a valid baseline state file.
    expect(loadState(dir)).toBeTypeOf("object")
  })
})
