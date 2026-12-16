import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { classifyMetric } from "../../script/gate/advancement-comparison.ts"

const SCRIPT = join(import.meta.dir, "..", "..", "script", "gate", "advancement-comparison.ts")
const env = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
}

const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env }).trim()

const write = (dir: string, path: string, content: string) => {
  const target = join(dir, path)
  mkdirSync(join(target, ".."), { recursive: true })
  writeFileSync(target, content)
}

/** A two-commit repo where the second commit improves tests/complexity and grows docs/prompt lines. */
const comparisonFixture = () => {
  const dir = mkdtempSync(join(tmpdir(), "adv-comparison-"))
  scratchDirs.push(dir)
  git(dir, "init", "-q", "-b", "dev")
  write(dir, "docs/changelog.html", "<html></html>\n")
  write(dir, "docs/note.md", "one\n")
  write(
    dir,
    "script/gate/bloat-budget.json",
    JSON.stringify({ trackedFiles: 100, testFiles: 5, markdownLines: 10, sourceLines: 100, changelogBytes: 1000 }),
  )
  write(
    dir,
    "script/gate/prompt-budget.json",
    JSON.stringify({
      groups: [{ name: "prompts", paths: ["src/core/prompts"], extensions: [".ts"], lines: 10 }],
      maxDuplicateLines: 0,
    }),
  )
  write(dir, "src/core/prompts/a.ts", 'export const a = "one"\nexport const b = "two"\n')
  write(
    dir,
    "src/complex.ts",
    [
      "export function choose(x: number): number {",
      "  if (x > 0) {",
      "    if (x > 10) {",
      "      return 2",
      "    }",
      "    return 1",
      "  }",
      "  return 0",
      "}",
      "",
    ].join("\n"),
  )
  write(dir, "test/base.test.ts", 'test("base", () => { expect(1).toBe(1) })\n')
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "old")
  const old = git(dir, "rev-parse", "HEAD")

  write(dir, "test/base.test.ts", [
    'test("base", () => { expect(1).toBe(1) })',
    'test("second", () => { expect(2).toBe(2) })',
    'it("third", () => { expect(3).toBe(3) })',
    "",
  ].join("\n"))
  write(dir, "test/new.test.ts", 'test("new", () => { expect(4).toBe(4) })\n')
  write(dir, "src/core/prompts/a.ts", 'export const a = "one"\nexport const b = "two"\nexport const c = "three"\n')
  write(dir, "src/complex.ts", "export function choose(x: number): number {\n  return x > 0 ? 1 : 0\n}\n")
  write(dir, "docs/note.md", ["one", "2", "3", "4", "5", "6", "7", "8", "9", ""].join("\n"))
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "new")
  return { dir, old, next: git(dir, "rev-parse", "HEAD") }
}

const runCli = (args: string[]) =>
  spawnSync("bun", [SCRIPT, ...args], { encoding: "utf8", env })

describe("classifyMetric", () => {
  test("pushes higher-is-better and lower-is-better metrics in opposite directions", () => {
    expect(classifyMetric("higher", 1, 2)).toBe("improved")
    expect(classifyMetric("higher", 2, 1)).toBe("regressed")
    expect(classifyMetric("lower", 2, 1)).toBe("improved")
    expect(classifyMetric("lower", 1, 2)).toBe("regressed")
    expect(classifyMetric("lower", 3, 3)).toBe("unchanged")
    expect(classifyMetric("higher", 3, 3)).toBe("unchanged")
  })
})

describe("advancement-comparison CLI", () => {
  test("reports before/after tests, bloat, codequality and prompt metrics with verdicts and cap pressure", () => {
    const { dir, old, next } = comparisonFixture()
    const result = runCli([dir, old, next])
    expect(result.status, result.stderr).toBe(0)
    const rec = JSON.parse(result.stdout)
    const metric = (id: string) => rec.metrics.find((item: { id: string }) => item.id === id)

    expect(metric("tests.testFiles")).toMatchObject({ before: 1, after: 2, delta: 1, verdict: "improved", cap: 5 })
    expect(metric("tests.testCases")).toMatchObject({ before: 1, after: 4, delta: 3, verdict: "improved" })
    expect(metric("bloat.markdownLines")).toMatchObject({ before: 1, after: 9, delta: 8, verdict: "regressed", cap: 10, capPercent: 90 })
    expect(metric("prompt.prompts")).toMatchObject({ before: 2, after: 3, delta: 1, verdict: "regressed", cap: 10 })
    expect(rec.improved).toContain("tests.testFiles 1 -> 2 (+1)")
    expect(rec.improved).toContain("tests.testCases 1 -> 4 (+3)")
    expect(rec.improved.some((line: string) => line.startsWith("codequality."))).toBe(true)
    expect(rec.regressed).toContain("bloat.markdownLines 1 -> 9 (+8)")
    expect(rec.needsImprovement).toContain("bloat.markdownLines 1 -> 9 (+8), 90% of cap 10")
    expect(rec.needsImprovement).toContain("prompt.prompts 2 -> 3 (+1), 30% of cap 10")
    expect(rec.unchangedCount).toBeGreaterThan(0)
    // Stored metrics stay compact: unchanged metrics away from cap pressure are counted only.
    expect(rec.metrics.every((item: { verdict: string; capPercent?: number }) => item.verdict !== "unchanged" || (item.capPercent ?? 0) >= 90)).toBe(true)
    expect(rec.metrics.some((item: { id: string }) => item.id === "tests.gateScripts")).toBe(false)
    expect(rec.summary).toEqual({
      improved: rec.improved.length,
      regressed: rec.regressed.length,
      unchanged: rec.unchangedCount,
    })
  })

  test("prints usage for help and bad arguments, and fails loudly on an unreadable ref", () => {
    const { dir, old, next } = comparisonFixture()
    const help = runCli(["--help"])
    expect(help.status).toBe(0)
    expect(help.stdout).toContain("usage: bun script/gate/advancement-comparison.ts")
    expect(help.stderr).toBe("")
    const badArgs = runCli([dir, old])
    expect(badArgs.status).toBe(2)
    expect(badArgs.stderr).toContain("usage: bun script/gate/advancement-comparison.ts")
    const badRef = runCli([dir, "no-such-ref", next])
    expect(badRef.status).toBe(1)
    expect(badRef.stderr).toContain("advancement-comparison:")
  })
})

describe("coordinator integration: comparison flows through merge-next and checklist", () => {
  const coordinator = join(import.meta.dir, "..", "..", "packages", "coordinator", "bin", "coordinator")
  const gateDir = join(import.meta.dir, "..", "..", "script", "gate")
  const copyGate = (dir: string, name: string) => {
    write(dir, `script/gate/${name}`, readFileSync(join(gateDir, name), "utf8"))
  }
  const hygiene = (dir: string) => {
    write(dir, ".agents/skills/clean-code-habits/scripts/code-hygiene.sh", "#!/usr/bin/env bash\nexit 0\n")
  }
  const coord = (cwd: string, args: string[]) =>
    spawnSync("bash", [coordinator, ...args], { cwd, encoding: "utf8", env })

  test("merge-next prints and records the comparison on one compact ledger line; checklist renders it", () => {
    const dir = mkdtempSync(join(tmpdir(), "adv-integration-"))
    scratchDirs.push(dir)
    git(dir, "init", "-q", "-b", "dev")
    write(dir, "package.json", '{"name":"fixture","scripts":{"check":"true"}}\n')
    write(dir, "docs/changelog.html", "<html><body></body></html>\n")
    write(dir, "test/base.test.ts", 'test("base", () => { expect(1).toBe(1) })\n')
    write(dir, "src/a.ts", "export function choose(x: number): number {\n  if (x > 0) {\n    if (x > 10) return 2\n    return 1\n  }\n  return 0\n}\n")
    write(dir, "script/gate/one.ts", "export {}\n")
    for (const name of ["advancement-comparison.ts", "bloat-budget.ts", "codequality.ts", "prompt-budget.ts"]) copyGate(dir, name)
    write(dir, "script/gate/bloat-budget.json", JSON.stringify({ trackedFiles: 100, testFiles: 10, markdownLines: 100, sourceLines: 100, changelogBytes: 1000 }))
    hygiene(dir)
    write(dir, ".goal-loop/coordinator/config.json", '{"devBranch":"dev","worktreeDir":"worktree"}\n')
    write(dir, ".goal-loop/coordinator/state.json", '{"version":1,"leases":{},"mergeLock":null}\n')
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "initial")

    expect(coord(dir, ["claim", "cmp-lease", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-cmp-lease")
    write(wt, "docs/changelog.html", "<!-- behavior-change: cmp-lease — advances the fixture. -->\n")
    write(wt, "test/base.test.ts", 'test("base", () => { expect(1).toBe(1) })\ntest("new", () => { expect(2).toBe(2) })\n')
    write(wt, "src/a.ts", "export function choose(x: number): number {\n  return x > 0 ? 1 : 0\n}\n")
    git(wt, "add", "-A")
    git(wt, "commit", "-qm", "work for cmp-lease")
    expect(coord(wt, ["submit"]).status).toBe(0)

    const merged = coord(wt, ["merge-next"])
    expect(merged.status, merged.stderr).toBe(0)
    expect(merged.stdout).toContain("advancement comparison (before -> after):")
    expect(merged.stdout).toContain("improved: tests.testCases")
    expect(merged.stdout).toContain("needs improvement:")
    expect(merged.stdout).toContain("advancement: yes")

    const ledger = readFileSync(join(dir, ".goal-loop/coordinator/advancement.jsonl"), "utf8")
    const lines = ledger.split("\n").filter((line) => line.length > 0)
    expect(lines.length).toBe(1)
    expect(lines[0]).not.toContain("\n")
    const record = JSON.parse(lines[0] ?? "")
    expect(record.comparison.old).toBeTruthy()
    expect(record.comparison.improved.some((line: string) => line.startsWith("tests.testCases"))).toBe(true)
    expect(record.comparison.needsImprovement.length).toBeGreaterThan(0)

    const human = coord(dir, ["checklist", "--slug", "cmp-lease"])
    expect(human.status, human.stderr).toBe(0)
    expect(human.stdout).toContain("advancement comparison (before -> after):")
    expect(human.stdout).toContain("improved: tests.testCases")
    expect(human.stdout).toContain("needs improvement:")

    const json = coord(dir, ["checklist", "--slug", "cmp-lease", "--json"])
    expect(json.status, json.stderr).toBe(0)
    expect(JSON.parse(json.stdout)[0].comparison.improved).toEqual(record.comparison.improved)
  })
})
