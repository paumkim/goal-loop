import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const coord = join(import.meta.dir, "..", "bin", "coordinator")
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

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})

const fixture = () => {
  const dir = mkdtempSync(join(tmpdir(), "coordinator-claim-"))
  scratchDirs.push(dir)
  git(dir, "init", "-q", "-b", "dev")
  mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
  writeFileSync(join(dir, ".goal-loop", "coordinator", "state.json"), '{"version":1,"leases":{},"mergeLock":null}\n')
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "init")
  return dir
}

const run = (dir: string, args: string[]) =>
  spawnSync("bash", [coord, ...args], { cwd: dir, encoding: "utf8", env })

const state = (dir: string) =>
  JSON.parse(readFileSync(join(dir, ".goal-loop", "coordinator", "state.json"), "utf8"))
const lease = (dir: string, slug: string) => state(dir).leases[slug]

describe("coordinator claim argument contract", () => {
  test("a fresh claim without --agent or --paths is refused, not recorded empty", () => {
    const dir = fixture()
    const bare = run(dir, ["claim", "bare"])
    expect(bare.status).toBe(1)
    expect(bare.stderr).toContain("claim needs --agent")
    expect(Object.keys(state(dir).leases)).toHaveLength(0)
  })

  test("--agent without --paths is refused: an empty scope would disable the overlap check", () => {
    const dir = fixture()
    const agentOnly = run(dir, ["claim", "half", "--agent", "t"])
    expect(agentOnly.status).toBe(1)
    expect(agentOnly.stderr).toContain("claim needs --paths")
  })

  test("--paths without --agent is refused: the lease must name its claimant", () => {
    const dir = fixture()
    const pathsOnly = run(dir, ["claim", "half", "--paths", "."])
    expect(pathsOnly.status).toBe(1)
    expect(pathsOnly.stderr).toContain("claim needs --agent")
  })

  test("a fresh claim with both records them", () => {
    const dir = fixture()
    const claimed = run(dir, ["claim", "full", "--agent", "t", "--paths", "."])
    expect(claimed.status, claimed.stderr).toBe(0)
    expect(claimed.stdout).toContain("claimed wt/full")
    expect(lease(dir, "full")).toMatchObject({ agent: "t", paths: ".", status: "claimed" })
  })

  test("--add-paths is the exception: it widens a recorded lease without repeating --agent/--paths", () => {
    const dir = fixture()
    expect(run(dir, ["claim", "widen-me", "--agent", "t", "--paths", "."]).status).toBe(0)
    const widened = run(dir, ["claim", "widen-me", "--add-paths", "extra.txt"])
    expect(widened.status, widened.stderr).toBe(0)
    expect(widened.stdout).toContain("widened wt/widen-me")
    expect(lease(dir, "widen-me")).toMatchObject({ agent: "t", paths: ".,extra.txt", status: "claimed" })
  })
})
