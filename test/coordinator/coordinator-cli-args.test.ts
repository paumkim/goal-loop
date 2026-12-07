import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Argument-shape validation for the top-level coordinator CLI: typo'd, missing,
// or misplaced flags must fail loud instead of silently defaulting or reporting
// success. Each test runs the real bin in a throwaway git repo.

const SCRIPT = join(import.meta.dir, "..", "..", "packages", "coordinator", "bin", "coordinator")

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
}

const git = (dir: string, args: string[]) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", "-C", dir, ...args], { env: GIT_ENV, encoding: "utf8" })

const run = (dir: string, args: string[]) =>
  spawnSync(SCRIPT, args, { cwd: dir, encoding: "utf8", env: GIT_ENV })

let dir = ""

const setup = () => {
  dir = mkdtempSync(join(tmpdir(), "coordinator-cli-args-"))
  git(dir, ["init", "-q", "-b", "dev"])
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", scripts: { check: "true" } }) + "\n")
  mkdirSync(join(dir, ".term", "coordinator"), { recursive: true })
  writeFileSync(join(dir, ".term/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
  writeFileSync(join(dir, ".term/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}\n')
  git(dir, ["add", "-A"])
  git(dir, ["commit", "-q", "-m", "initial"])
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ""
})

const leases = () => JSON.parse(readFileSync(join(dir, ".term/coordinator/state.json"), "utf8")).leases

describe("coordinator queue argument validation", () => {
  test("queue --bogus exits 1 naming the unknown option", () => {
    setup()
    const result = run(dir, ["queue", "--bogus"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("--bogus")
  })

  test("queue --json extra exits 1 on the extra positional", () => {
    setup()
    const result = run(dir, ["queue", "--json", "extra"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("extra")
  })

  test("queue --help prints usage and exits 0", () => {
    setup()
    const result = run(dir, ["queue", "--help"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("usage: coordinator")
    expect(result.stdout).toContain("queue [--json]")
  })

  test("queue --json still works", () => {
    setup()
    const result = run(dir, ["queue", "--json"])
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout).queue).toEqual([])
  })
})

describe("coordinator claim/submit argument validation", () => {
  test("claim with a typo'd flag exits 1 and creates no lease, branch, or worktree", () => {
    setup()
    const result = run(dir, ["claim", "task", "--ageent", "bob", "--paths", "src"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("error: unknown flag --ageent")
    expect(leases()).toEqual({})
    expect(git(dir, ["branch", "--list", "wt/task-bob"]).trim()).toBe("")
    expect(existsSync(join(dir, "worktree", "wt-task-bob"))).toBe(false)
  })

  test("claim --agent= exits 1 instead of storing an empty agent", () => {
    setup()
    const result = run(dir, ["claim", "task", "--agent=", "--paths", "src"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("--agent requires a value")
    expect(leases()).toEqual({})
  })

  test("claim --paths= exits 1 instead of storing empty paths", () => {
    setup()
    const result = run(dir, ["claim", "task", "--agent", "bob", "--paths="])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("--paths requires a value")
    expect(leases()).toEqual({})
  })

  test("claim --agent with a flag-like value exits 1", () => {
    setup()
    const result = run(dir, ["claim", "task", "--agent", "--paths", "src"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("--agent requires a value")
    expect(leases()).toEqual({})
  })

  test("submit --froce exits 1 on the unknown flag before the branch guard", () => {
    setup()
    const result = run(dir, ["submit", "--froce"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("error: unknown flag --froce")
    expect(result.stderr).not.toContain("submit requires current branch")
  })
})

describe("coordinator merge-next argument validation", () => {
  // Every case here is a parse error: merge_next_parse_args exits before any
  // lease lookup or merge work, so none of them can land anything.
  test("merge-next --target= exits 1 instead of falling back to no target", () => {
    setup()
    const result = run(dir, ["merge-next", "--target="])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("--target requires a value")
  })

  test("merge-next --target --force exits 1 instead of eating --force as the slug", () => {
    setup()
    const result = run(dir, ["merge-next", "--target", "--force"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("--target requires a value")
  })

  test("merge-next with both a positional slug and --target exits 1 (either order)", () => {
    setup()
    const positionalFirst = run(dir, ["merge-next", "some-slug", "--target", "other-slug"])
    expect(positionalFirst.status).toBe(1)
    expect(positionalFirst.stderr).toContain("cannot be combined")
    const targetFirst = run(dir, ["merge-next", "--target", "other-slug", "some-slug"])
    expect(targetFirst.status).toBe(1)
    expect(targetFirst.stderr).toContain("unexpected argument some-slug")
  })
})

describe("coordinator checklist argument validation", () => {
  test("checklist --slug --json exits 1 instead of taking --json as the slug", () => {
    setup()
    const result = run(dir, ["checklist", "--slug", "--json"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("--slug needs a value")
  })

  // Pinned choice: checklist supports the --slug=<v> form (like claim's
  // --agent= forms), with empty values rejected.
  test("checklist --slug=<v> is supported and --slug= is rejected", () => {
    setup()
    const empty = run(dir, ["checklist", "--slug="])
    expect(empty.status).toBe(1)
    expect(empty.stderr).toContain("--slug needs a value")
    const ok = run(dir, ["checklist", "--slug=some-lease", "--json"])
    expect(ok.status).toBe(0)
    expect(JSON.parse(ok.stdout)).toEqual([])
  })
})

describe("coordinator merge-done/merge-abort argument validation", () => {
  test("merge-done --help prints usage and exits 0", () => {
    setup()
    const result = run(dir, ["merge-done", "--help"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("usage: coordinator merge-done <slug>")
  })

  test("merge-done --bogus exits 1 instead of treating it as a slug", () => {
    setup()
    const result = run(dir, ["merge-done", "--bogus"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("error: unknown flag --bogus")
  })

  test("merge-abort --help prints usage and exits 0", () => {
    setup()
    const result = run(dir, ["merge-abort", "--help"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("usage: coordinator merge-abort <slug>")
  })

  test("merge-abort some-slug extra exits 1 on the second positional", () => {
    setup()
    const result = run(dir, ["merge-abort", "some-slug", "extra"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("unexpected argument extra")
  })
})

describe("coordinator empty = value validation", () => {
  test("heartbeat --slug= and identify --slug= exit 1 instead of falling back to the branch slug", () => {
    setup()
    const hb = run(dir, ["heartbeat", "--slug="])
    expect(hb.status).toBe(1)
    expect(hb.stderr).toContain("--slug requires a value")
    const id = run(dir, ["identify", "sess1", "--slug="])
    expect(id.status).toBe(1)
    expect(id.stderr).toContain("--slug requires a value")
  })

  test("await-merge --timeout= exits 1 (already caught by the integer validation)", () => {
    setup()
    const result = run(dir, ["await-merge", "--timeout="])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("--timeout must be a non-negative integer")
  })

  test("status --json --all still works", () => {
    setup()
    const result = run(dir, ["status", "--json", "--all"])
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout).leases).toEqual({})
  })
})
