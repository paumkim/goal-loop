import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// `coordinator feedback` is the capture half of the agent feedback channel: it turns one
// quoted report plus the local context (branch, lease, session, failing command) into a
// backlog item with provenance. The real backlog script is exercised elsewhere; here a fake
// `bun` on PATH records exactly what the wrapper hands it, so the JSON contract is pinned.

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

let dir = ""
let captureDir = ""
let binDir = ""

const run = (args: string[]) =>
  spawnSync(SCRIPT, args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...GIT_ENV, CAPTURE_DIR: captureDir, PATH: `${binDir}:${process.env.PATH ?? ""}` },
  })

const captured = (): { argv: string[]; item: Record<string, unknown> } => ({
  argv: readFileSync(join(captureDir, "argv"), "utf8").trim().split("\n"),
  item: JSON.parse(readFileSync(join(captureDir, "stdin"), "utf8")) as Record<string, unknown>,
})

const setup = () => {
  dir = mkdtempSync(join(tmpdir(), "coordinator-feedback-"))
  captureDir = mkdtempSync(join(tmpdir(), "coordinator-feedback-capture-"))
  binDir = mkdtempSync(join(tmpdir(), "coordinator-feedback-bin-"))
  git(dir, ["init", "-q", "-b", "dev"])
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", scripts: { check: "true" } }) + "\n")
  mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
  writeFileSync(join(dir, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
  writeFileSync(join(dir, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}\n')
  mkdirSync(join(dir, "script", "diag"), { recursive: true })
  writeFileSync(join(dir, "script", "diag", "backlog-harvest.ts"), "// fixture entry point\n")
  const fakeBun = join(binDir, "bun")
  writeFileSync(fakeBun, '#!/usr/bin/env bash\nprintf \'%s\\n\' "$@" > "$CAPTURE_DIR/argv"\ncat > "$CAPTURE_DIR/stdin"\nprintf \'backlog add: added fixture\\n\'\n')
  chmodSync(fakeBun, 0o755)
  git(dir, ["add", "-A"])
  git(dir, ["commit", "-q", "-m", "initial"])
}

afterEach(() => {
  for (const scratch of [dir, captureDir, binDir]) if (scratch) rmSync(scratch, { recursive: true, force: true })
  dir = ""
  captureDir = ""
  binDir = ""
})

describe("coordinator feedback", () => {
  test("files one agent item with provenance from the main checkout", () => {
    setup()
    const result = run(["feedback", "merge-next hangs on dirty main", "--priority", "2", "--command", "coordinator merge-next --wait"])
    expect(result.status).toBe(0)
    const { argv, item } = captured()
    expect(argv[0]).toBe(join(dir, "script", "diag", "backlog-harvest.ts"))
    expect(argv.slice(1)).toEqual(["--add", "-"])
    expect(item).toMatchObject({
      id: "feedback-merge-next-hangs-on-dirty-main",
      title: "merge-next hangs on dirty main",
      category: "feedback",
      priority: 2,
      status: "open",
      finding: "merge-next hangs on dirty main",
      source: "agent",
      reporter: "main",
      dedupeKeys: ["feedback-merge-next-hangs-on-dirty-main"],
    })
    expect(String(item.context)).toContain("branch=dev")
    expect(String(item.context)).toContain(`cwd=${dir}`)
    expect(String(item.context)).toContain("command=coordinator merge-next --wait")
    expect(String(item.improvement)).toContain("coordinator merge-next --wait")
  })

  test("reads the lease, agent and session from a wt/<slug> branch and reminds to commit the ledger", () => {
    setup()
    writeFileSync(
      join(dir, ".goal-loop/coordinator/state.json"),
      JSON.stringify({ version: 1, leases: { foo: { agent: "t", session: "ses_x", status: "claimed" } }, mergeLock: null }) + "\n",
    )
    git(dir, ["checkout", "-q", "-b", "wt/foo"])
    const result = run(["feedback", "the witness cache never expires"])
    expect(result.status).toBe(0)
    const { item } = captured()
    expect(item.reporter).toBe("foo")
    expect(String(item.context)).toContain("agent=t")
    expect(String(item.context)).toContain("session=ses_x")
    expect(result.stdout).toContain("docs/improvement-backlog.json")
  })

  test("refuses a bad priority, empty text and a checkout without the backlog script", () => {
    setup()
    expect(run(["feedback", "x", "--priority", "9"]).status).toBe(2)
    expect(run(["feedback", "   "]).status).toBe(1)
    rmSync(join(dir, "script", "diag", "backlog-harvest.ts"))
    const missing = run(["feedback", "x"])
    expect(missing.status).toBe(1)
    expect(missing.stderr).toContain("backlog-harvest.ts not found")
    expect(existsSync(join(captureDir, "argv"))).toBe(false)
  })

  test("rejects a second positional argument instead of guessing which text to file", () => {
    setup()
    const result = run(["feedback", "first", "second"])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("quote the whole feedback text")
  })
})
