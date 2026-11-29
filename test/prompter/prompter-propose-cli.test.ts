import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const CLI = join(import.meta.dir, "../../src/prompter/cli.ts")

const makeRepo = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "prompter-propose-"))
  mkdirSync(join(dir, "docs"))
  mkdirSync(join(dir, ".prompter"))
  writeFileSync(join(dir, "AUTONOMY.md"), "# Backlog\n\n- [ ] human task\n")
  writeFileSync(join(dir, "docs/improvement-backlog.json"), JSON.stringify({ items: [
    { status: "open", id: "a", title: "Fix the race", priority: 1, finding: "stale re-pull", improvement: "guard in-flight pulls" },
    { status: "open", id: "b", title: "Also fix branch names", priority: 2, finding: "ref directory", improvement: "check the ref file" },
    { status: "done", id: "old", title: "Already landed", priority: 1 },
  ] }))
  return dir
}

const propose = (dir: string, ...flags: string[]) => {
  const result = Bun.spawnSync({ cmd: [process.execPath, CLI, "propose", ...flags, "--repo", dir] })
  return { exitCode: result.exitCode, stdoutText: String(result.stdout), stderrText: String(result.stderr) }
}

const proposeStdin = (dir: string, rows: unknown[], ...flags: string[]) => {
  const result = Bun.spawnSync({
    cmd: [process.execPath, CLI, "propose", ...flags, "--repo", dir],
    stdin: new TextEncoder().encode(JSON.stringify(rows)),
  })
  return { exitCode: result.exitCode, stdoutText: String(result.stdout), stderrText: String(result.stderr) }
}

describe("prompter propose CLI", () => {
  test("harvest is dry-run by default and dedupes on a second run", () => {
    const dir = makeRepo()
    try {
      const dry = propose(dir, "--harvest")
      expect(dry.exitCode).toBe(0)
      expect(dry.stdoutText).toContain("DRY RUN")
      expect(dry.stdoutText).toContain("Fix the race")
      expect(dry.stdoutText).toContain("prompter-intake: key=ledger:a severity=P1")
      expect(readFileSync(join(dir, "AUTONOMY.md"), "utf8")).toBe("# Backlog\n\n- [ ] human task\n")

      const applied = propose(dir, "--harvest", "--apply")
      expect(applied.exitCode).toBe(0)
      const text = readFileSync(join(dir, "AUTONOMY.md"), "utf8")
      expect(text).toContain("Fix the race")
      expect(text).toContain("prompter-intake: key=ledger:a severity=P1")
      expect(text).toContain("Also fix branch names")
      expect(text).not.toContain("Already landed")

      const again = propose(dir, "--harvest", "--apply")
      expect(again.exitCode).toBe(0)
      expect(again.stdoutText).toContain("nothing new")
      expect(readFileSync(join(dir, "AUTONOMY.md"), "utf8")).toBe(text)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("--limit pages by severity and reports what is left", () => {
    const dir = makeRepo()
    try {
      const first = propose(dir, "--harvest", "--limit=1", "--apply")
      expect(first.exitCode).toBe(0)
      expect(first.stdoutText).toContain("1 left")
      const text = readFileSync(join(dir, "AUTONOMY.md"), "utf8")
      expect(text).toContain("key=ledger:a")
      expect(text).not.toContain("key=ledger:b")

      const second = propose(dir, "--harvest", "--limit=1", "--apply")
      expect(second.stdoutText).toContain("key=ledger:b")
      expect(second.stdoutText).not.toContain("1 left")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("duplicate keys in one stdin batch consume one slot and write one line", () => {
    const dir = makeRepo()
    try {
      const rows = [
        { key: "dup", objective: "first duplicate task", severity: "P3", source: "src/a" },
        { key: "dup", objective: "second duplicate task", severity: "P1", source: "src/b" },
        { key: "other", objective: "a distinct task", severity: "P4", source: "src/c" },
      ]
      const dry = proposeStdin(dir, rows, "--limit=2")
      expect(dry.exitCode).toBe(0)
      expect(dry.stdoutText).toContain("DRY RUN — 2 new line(s)")
      expect(dry.stdoutText.match(/prompter-intake: key=dup/g) ?? []).toHaveLength(1)
      expect(dry.stdoutText).toContain("key=other")

      const applied = proposeStdin(dir, rows, "--limit=2", "--apply")
      expect(applied.exitCode).toBe(0)
      expect(applied.stdoutText).toContain("appended 2 line(s) to")
      expect(applied.stdoutText.match(/prompter-intake: key=dup/g) ?? []).toHaveLength(1)
      const text = readFileSync(join(dir, "AUTONOMY.md"), "utf8")
      expect(text.match(/prompter-intake: key=dup/g) ?? []).toHaveLength(1)
      expect(text).toContain("key=other")

      const again = proposeStdin(dir, rows, "--apply")
      expect(again.exitCode).toBe(0)
      expect(again.stdoutText).toContain("nothing new")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("refuses a repo outside allowedRepos and a broken ledger", () => {
    const dir = makeRepo()
    try {
      writeFileSync(join(dir, ".prompter/config.json"), JSON.stringify({ allowedRepos: ["/definitely/not/this/repo"] }))
      const blocked = propose(dir, "--harvest", "--apply")
      expect(blocked.exitCode).toBe(1)
      expect(blocked.stderrText).toContain("allowedRepos")

      writeFileSync(join(dir, ".prompter/config.json"), "{}")
      writeFileSync(join(dir, "docs/improvement-backlog.json"), "not json")
      const broken = propose(dir, "--harvest", "--apply")
      expect(broken.exitCode).toBe(1)
      expect(broken.stderrText).toContain("improvement-backlog.json")
      expect(readFileSync(join(dir, "AUTONOMY.md"), "utf8")).toBe("# Backlog\n\n- [ ] human task\n")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
