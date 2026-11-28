/** A crashed tick can leave several tasks `running`; recovery must mark each one on its own backlog line. */
import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { parseBacklog } from "../../src/prompter/backlog.ts"
import { loadState } from "../../src/prompter/state.ts"
import type { TaskState } from "../../src/prompter/types.ts"

const cli = path.resolve(import.meta.dir, "..", "..", "src", "prompter", "cli.ts")
const git = (cwd: string, ...args: string[]): string => spawnSync("git", args, { cwd, encoding: "utf8" }).stdout.trim()

const record = (id: string, status: TaskState["status"], repo: string): TaskState => ({
  id, objective: `${id} task`, status, repo, branch: `autonomy/${id}`,
  worktree: path.join(repo, "worktree", id),
  requestedAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
})

describe("recoverRunning", () => {
  test("two running tasks each get an interrupted marker on their own line", () => {
    const repo = mkdtempSync(path.join(tmpdir(), "prompter-recover-"))
    const home = mkdtempSync(path.join(tmpdir(), "prompter-recover-home-"))
    git(repo, "init", "-q", "-b", "dev")
    git(repo, "config", "user.email", "test@local")
    git(repo, "config", "user.name", "test")
    const backlog = "# Backlog\n\n"
      + "- [ ] alpha task <!-- prompter: running id=alpha -->\n"
      + "- [ ] beta task <!-- prompter: running id=beta -->\n"
      + "- [ ] gamma task <!-- prompter: in_review id=gamma -->\n"
    writeFileSync(path.join(repo, "BACKLOG.md"), backlog)
    mkdirSync(path.join(repo, ".prompter"), { recursive: true })
    const stateFile = path.join(repo, "journal.jsonl")
    writeFileSync(path.join(repo, ".prompter", "config.json"), JSON.stringify({
      backlog: "BACKLOG.md", stateFile, baseBranch: "dev", requireCleanTree: false,
    }))
    const before = [record("alpha", "running", repo), record("beta", "running", repo), record("gamma", "in_review", repo)]
    writeFileSync(stateFile, before.map((r) => JSON.stringify(r)).join("\n") + "\n")
    git(repo, "add", ".")
    git(repo, "commit", "-q", "-m", "init")

    // The in-review task stops the tick after recovery, before any new work starts.
    const run = spawnSync(process.execPath, [cli, "tick", repo], {
      cwd: repo, encoding: "utf8", timeout: 30_000,
      env: { ...process.env, PROMPTER_HOME: home },
    })
    expect(run.error).toBeUndefined()
    expect(run.status).toBe(0)
    expect(run.stdout).toContain("awaiting review")

    const lines = parseBacklog(readFileSync(path.join(repo, "BACKLOG.md"), "utf8"))
    const alpha = lines.find((l) => l.id === "alpha")!
    const beta = lines.find((l) => l.id === "beta")!
    expect(alpha.objective).toBe("alpha task")
    expect(beta.objective).toBe("beta task")
    expect(alpha.marker?.status).toBe("interrupted")
    expect(beta.marker?.status).toBe("interrupted")
    expect(alpha.index).not.toBe(beta.index)
    const states = loadState(stateFile)
    expect(states.get("alpha")?.status).toBe("interrupted")
    expect(states.get("beta")?.status).toBe("interrupted")
  })
})
