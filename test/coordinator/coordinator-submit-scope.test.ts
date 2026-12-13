import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from "node:fs"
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
const runAt = (cwd: string, args: string[]) => spawnSync(SCRIPT, args, { cwd, encoding: "utf8", env: GIT_ENV })

let dir: string

const setup = (extra?: (root: string) => void) => {
  dir = mkdtempSync(join(tmpdir(), "coordinator-submit-scope-"))
  git(dir, ["init", "-q", "-b", "dev"])
  mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
  writeFileSync(join(dir, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
  writeFileSync(join(dir, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}\n')
  extra?.(dir)
  git(dir, ["add", "-A"])
  git(dir, ["commit", "-q", "-m", "initial"])
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

const leaseStatus = (slug: string) =>
  JSON.parse(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8")).leases[slug].status as string

describe("submit refuses dirt anywhere in the worktree, not just the caller's directory", () => {
  test("submitting from a nested directory with a dirty file at the worktree root is refused", () => {
    setup()
    expect(runAt(dir, ["claim", "nested-dirty", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-nested-dirty")
    const nested = join(wt, "sub", "deep")
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(nested, "committed.txt"), "work\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "nested work"])

    // The caller's cwd is clean; only the worktree root is dirty.
    writeFileSync(join(wt, "root-dirty.txt"), "uncommitted\n")
    const refused = runAt(nested, ["submit"])
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain("uncommitted file(s)")
    expect(leaseStatus("nested-dirty")).toBe("claimed")

    // Once the root file is committed, a nested submit works (the scope check is root-wide, not cwd-only).
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "root work"])
    const ok = runAt(nested, ["submit"])
    expect(ok.status).toBe(0)
    expect(ok.stdout).toContain("submitted wt/nested-dirty")
    expect(leaseStatus("nested-dirty")).toBe("submitted")
  })
})

describe("submit runs the clean-code hygiene preflight on changed source files", () => {
  const hygieneSetup = () =>
    setup((root) => {
      // Rotate the gate to a fixture skill: the shipped default script is absent, so a
      // submit that ignored the cleancode config would skip hygiene instead of failing.
      writeFileSync(
        join(root, ".goal-loop/coordinator/config.json"),
        '{"devBranch":"dev","worktreeDir":"worktree","cleancode":{"skill":"test-skill","hygieneScript":"check.sh"}}\n',
      )
      mkdirSync(join(root, ".agents/skills/test-skill"), { recursive: true })
      writeFileSync(
        join(root, ".agents/skills/test-skill/check.sh"),
        '#!/usr/bin/env bash\nfor f in "$@"; do grep -q HYGIENE_FINDING "$f" && { echo "finding in $f"; exit 1; }; done\nexit 0\n',
      )
    })
  const commitSource = (wt: string, text: string) => {
    mkdirSync(join(wt, "src"), { recursive: true })
    writeFileSync(join(wt, "src/probe.ts"), text)
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "source work"])
  }

  test("refuses findings on a changed source file and keeps the lease claimed", () => {
    hygieneSetup()
    expect(runAt(dir, ["claim", "hygiene-finding", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-hygiene-finding")
    commitSource(wt, "// HYGIENE_FINDING\n")

    const refused = runAt(wt, ["submit"])
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain("code-hygiene findings")
    expect(refused.stderr).toContain("finding in src/probe.ts")
    expect(leaseStatus("hygiene-finding")).toBe("claimed")

    const overridden = runAt(wt, ["submit", "--no-hygiene"])
    expect(overridden.status).toBe(0)
    expect(overridden.stdout).not.toContain("hygiene:")
    expect(leaseStatus("hygiene-finding")).toBe("submitted")
  })

  test("checks an extensionless script that carries a shebang", () => {
    hygieneSetup()
    expect(runAt(dir, ["claim", "hygiene-shebang", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-hygiene-shebang")
    mkdirSync(join(wt, "bin"), { recursive: true })
    writeFileSync(join(wt, "bin/tool"), "#!/usr/bin/env bash\n# HYGIENE_FINDING\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "script work"])

    const refused = runAt(wt, ["submit"])
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain("finding in bin/tool")
    expect(leaseStatus("hygiene-shebang")).toBe("claimed")
  })

  test("passes a clean source file", () => {
    hygieneSetup()
    expect(runAt(dir, ["claim", "hygiene-clean", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-hygiene-clean")
    commitSource(wt, "// clean\n")
    const ok = runAt(wt, ["submit"])
    expect(ok.status).toBe(0)
    expect(ok.stdout).toContain("hygiene: ok")
  })
})
