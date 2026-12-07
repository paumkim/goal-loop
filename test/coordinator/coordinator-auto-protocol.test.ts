import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const SCRIPT = join(import.meta.dir, "..", "..", "packages", "coordinator", "bin", "coordinator")
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
}
const git = (dir: string, args: string[]) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", "-C", dir, ...args], { env: GIT_ENV, encoding: "utf8" })
const run = (dir: string, args: string[], extraEnv?: Record<string, string>) =>
  spawnSync(SCRIPT, args, { cwd: dir, encoding: "utf8", env: { ...GIT_ENV, ...(extraEnv ?? {}) } })

let dir: string

const setup = () => {
  dir = mkdtempSync(join(tmpdir(), "coordinator-auto-protocol-"))
  git(dir, ["init", "-q", "-b", "dev"])
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", scripts: { check: "true" } }) + "\n")
  writeFileSync(join(dir, "tracked.txt"), "base\n")
  mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
  writeFileSync(join(dir, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
  writeFileSync(join(dir, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}\n')
  git(dir, ["add", "-A"])
  git(dir, ["commit", "-q", "-m", "initial"],)
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

const lease = (slug: string) =>
  JSON.parse(readFileSync(join(dir, ".goal-loop", "coordinator", "state.json"), "utf8")).leases[slug] as Record<string, unknown>

/** Hold the real merge-lock flock with a live holder, like a peer running merge-next. */
const holdLock = (seconds: number) => {
  const lockFile = join(dir, ".goal-loop", "coordinator", ".merge-lock-file")
  const holder = join(dir, ".goal-loop", "coordinator", ".merge-lock", "holder")
  mkdirSync(join(holder, ".."), { recursive: true })
  return Bun.spawn(["bash", "-c",
    `exec 9<>${lockFile}; flock 9; printf 'slug=peer branch=wt/peer pid=%s started=%s\\n' "$$" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > ${holder}; sleep ${seconds}; rm -f ${holder}`,
  ], { env: GIT_ENV, stdout: "ignore", stderr: "ignore" })
}

describe("coordinator mechanical protocol is automatic", () => {
  test("claim prints the merge recommendation and stamps a live heartbeat without being asked", () => {
    setup()
    const result = run(dir, ["claim", "auto", "--agent", "t", "--paths", "src/**"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("merge-status:")
    expect(result.stdout).toContain("no merge in progress")
    const record = lease("auto")!
    expect(record.status).toBe("claimed")
    expect(typeof record.activityAt).toBe("string")
    expect(record.activity).toBe("claimed auto — ready for work")
  })

  test("submit prints the merge recommendation and stamps an awaiting-merge heartbeat", () => {
    setup()
    expect(run(dir, ["claim", "auto", "--agent", "t", "--paths", "src/**"]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-auto")
    mkdirSync(join(wt, "src"), { recursive: true })
    writeFileSync(join(wt, "src/work.txt"), "work\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "work"])
    const result = run(wt, ["submit"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("merge-status:")
    expect(result.stdout).toContain("no merge in progress")
    const record = lease("auto")!
    expect(record.status).toBe("submitted")
    expect(typeof record.activityAt).toBe("string")
    expect(record.activity).toBe("submitted auto — awaiting merge")
  })

  test("submit queues immediately during a live merge instead of waiting out the lock", async () => {
    setup()
    expect(run(dir, ["claim", "auto", "--agent", "t", "--paths", "src/**"]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-auto")
    mkdirSync(join(wt, "src"), { recursive: true })
    writeFileSync(join(wt, "src/work.txt"), "work\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "work"])
    const holder = holdLock(3)
    // Give the peer process time to take the flock and publish its holder line.
    await new Promise((resolve) => setTimeout(resolve, 300))
    const startedAt = Date.now()
    const result = run(wt, ["submit"])
    // The holder sleeps 3s; a submit that waited out the lock could not return this fast.
    expect(Date.now() - startedAt).toBeLessThan(2500)
    expect(result.status).toBe(0)
    expect(result.stderr).toContain("submitting without waiting")
    expect(lease("auto")!.status).toBe("submitted")
    await holder.exited
  })

  test("claim stays legal during a live merge and still reports the lock", async () => {
    setup()
    const holder = holdLock(2)
    await new Promise((resolve) => setTimeout(resolve, 300))
    const result = run(dir, ["claim", "during", "--agent", "t", "--paths", "other/**"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("merge in progress")
    expect(lease("during")!.status).toBe("claimed")
    await holder.exited
  })
})
