import { afterAll, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const helper = join(import.meta.dir, "..", "bin", "advancement-checklist")
const env = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
}
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env }).trim()

const dir = mkdtempSync(join(tmpdir(), "adv-preserved-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test("a dead fixture with no test case may be removed", () => {
  // Regression (dead-export-leftovers-round4): the file count treated test/core-fixtures.ts
  // as a test although it declares none, so the gate forced the dead file back. Coverage is
  // the test-case count: it stays 2 -> 2 while the file count shrinks 2 -> 1.
  git(dir, "init", "-q")
  for (const path of ["docs", "script/gate", "test", ".agents/skills/clean-code-habits/scripts"]) {
    mkdirSync(join(dir, path), { recursive: true })
  }
  writeFileSync(join(dir, "docs/changelog.html"), "<html></html>\n")
  writeFileSync(join(dir, "script/gate/one.ts"), "export {}\n")
  writeFileSync(join(dir, "test/existing.test.ts"), "test('old', () => {})\ntest('older', () => {})\n")
  writeFileSync(join(dir, "test/core-fixtures.ts"), "export const FIXTURE = 1\n")
  writeFileSync(join(dir, ".agents/skills/clean-code-habits/scripts/code-hygiene.sh"), "#!/usr/bin/env bash\nexit 0\n")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "old")
  const old = git(dir, "rev-parse", "HEAD")
  unlinkSync(join(dir, "test/core-fixtures.ts"))
  writeFileSync(join(dir, "docs/changelog.html"), "<!-- behavior-change: my-lease — advances X. -->\n")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "remove dead fixture")
  const rec = JSON.parse(execFileSync("bash", [helper, dir, old, git(dir, "rev-parse", "HEAD"), "my-lease", "yes"], { encoding: "utf8", env }))
  const check = (id: string) => rec.checks.find((c: { id: string }) => c.id === id)
  expect(check("preserved").ok).toBe("yes")
  expect(check("preserved").detail).toContain("test cases 2 -> 2")
  expect(check("preserved").detail).toContain("test files 2 -> 1")
  // The deletion itself is not test evidence; the lease must still add or modify a test.
  expect(check("tested").ok).toBe("no")
})
