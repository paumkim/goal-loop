import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs"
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

const leaseRecord = (slug: string) =>
  JSON.parse(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8")).leases[slug] as Record<string, unknown>

const leasePaths = (slug: string) => leaseRecord(slug).paths as string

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
  const hygieneSetup = (hygieneBody = '#!/usr/bin/env bash\nif [ "${1:-}" = "--help" ]; then exit 0; fi\nif [ "${1:-}" = "--" ]; then shift; fi\nfor f in "$@"; do grep -q HYGIENE_FINDING -- "$f" && { echo "finding in $f"; exit 1; }; done\nexit 0\n') =>
    setup((root) => {
      // Rotate the gate to a fixture skill: the shipped default script is absent, so a
      // submit that ignored the cleancode config would skip hygiene instead of failing.
      writeFileSync(
        join(root, ".goal-loop/coordinator/config.json"),
        '{"devBranch":"dev","worktreeDir":"worktree","cleancode":{"skill":"test-skill","hygieneScript":"check.sh"}}\n',
      )
      mkdirSync(join(root, ".agents/skills/test-skill"), { recursive: true })
      writeFileSync(join(root, ".agents/skills/test-skill/check.sh"), hygieneBody)
    })
  const commitSource = (wt: string, text: string) => {
    mkdirSync(join(wt, "src"), { recursive: true })
    writeFileSync(join(wt, "src/probe.ts"), text)
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "source work"])
  }
  const outsideHygiene = () => {
    const outside = mkdtempSync(join(tmpdir(), "coordinator-submit-outside-"))
    const marker = join(outside, "executed")
    const script = join(outside, "hygiene.sh")
    writeFileSync(script, `#!/usr/bin/env bash\nprintf executed > '${marker}'\n`)
    return { outside, marker, script }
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

  test("treats a leading-dash script name as a path during hygiene", () => {
    hygieneSetup()
    expect(runAt(dir, ["claim", "hygiene-leading-dash", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-hygiene-leading-dash")
    writeFileSync(join(wt, "--help"), "#!/usr/bin/env bash\n# HYGIENE_FINDING\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "leading-dash script"])

    const refused = runAt(wt, ["submit"])
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain("finding in --help")
    expect(leaseStatus("hygiene-leading-dash")).toBe("claimed")
  })

  test("refuses a looped touched source file and keeps the lease claimed", () => {
    hygieneSetup()
    expect(runAt(dir, ["claim", "hygiene-loop", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-hygiene-loop")
    mkdirSync(join(wt, "src"), { recursive: true })
    symlinkSync("loop.ts", join(wt, "src", "loop.ts"))
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "looped source"])

    const refused = runAt(wt, ["submit"])
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain("not a readable file")
    expect(refused.stderr).toContain("src/loop.ts")
    expect(leaseStatus("hygiene-loop")).toBe("claimed")
  })

  test("refuses a looped touched source file when the hygiene script is missing", () => {
    setup((root) => {
      writeFileSync(
        join(root, ".goal-loop/coordinator/config.json"),
        '{"devBranch":"dev","worktreeDir":"worktree","cleancode":{"skill":"test-skill","hygieneScript":"missing-check.sh"}}\n',
      )
    })
    expect(runAt(dir, ["claim", "hygiene-loop-missing-script", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-hygiene-loop-missing-script")
    mkdirSync(join(wt, "src"), { recursive: true })
    symlinkSync("loop.ts", join(wt, "src", "loop.ts"))
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "looped source"])

    const refused = runAt(wt, ["submit"])
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain("not a readable file")
    expect(refused.stderr).toContain("src/loop.ts")
    expect(refused.stderr).not.toContain("hygiene: skipped")
    expect(leaseStatus("hygiene-loop-missing-script")).toBe("claimed")
  })

  test("refuses a readable source symlink without reading it or executing hygiene", () => {
    const outside = mkdtempSync(join(tmpdir(), "coordinator-submit-source-"))
    const marker = join(outside, "hygiene-executed")
    try {
      hygieneSetup(`#!/usr/bin/env bash\nprintf executed > '${marker}'\n`)
      const slug = "hygiene-source-symlink"
      expect(runAt(dir, ["claim", slug, "--agent", "t", "--paths", "."]).status).toBe(0)
      const wt = join(dir, "worktree", `wt-${slug}`)
      mkdirSync(join(wt, "src"), { recursive: true })
      writeFileSync(join(outside, "secret.ts"), "// HYGIENE_FINDING\n")
      symlinkSync(join(outside, "secret.ts"), join(wt, "src", "leak"))
      git(wt, ["add", "-A"])
      git(wt, ["commit", "-q", "-m", "symlinked source"])

      const refused = runAt(wt, ["submit"])
      expect(refused.status).toBe(1)
      expect(refused.stderr).toContain("symbolic link")
      expect(refused.stderr).toContain("src/leak")
      expect(refused.stderr).not.toContain("HYGIENE_FINDING")
      expect(existsSync(marker)).toBe(false)
      expect(leaseStatus(slug)).toBe("claimed")
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  test("refuses an in-repository source symlink alias", () => {
    hygieneSetup()
    const slug = "hygiene-source-alias"
    expect(runAt(dir, ["claim", slug, "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", `wt-${slug}`)
    mkdirSync(join(wt, "src"), { recursive: true })
    writeFileSync(join(wt, "src", "probe.ts"), "// clean\n")
    symlinkSync("probe.ts", join(wt, "src", "alias.ts"))
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "source alias"])

    const refused = runAt(wt, ["submit"])
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain("symbolic link")
    expect(refused.stderr).toContain("src/alias.ts")
    expect(leaseStatus(slug)).toBe("claimed")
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

  test("refuses an absolute configured hygiene script without executing it", () => {
    const outside = outsideHygiene()
    try {
      setup((root) => {
        writeFileSync(
          join(root, ".goal-loop/coordinator/config.json"),
          JSON.stringify({ devBranch: "dev", worktreeDir: "worktree", cleancode: { skill: "test-skill", hygieneScript: outside.script } }),
        )
      })
      const slug = "hygiene-absolute"
      expect(runAt(dir, ["claim", slug, "--agent", "t", "--paths", "."]).status).toBe(0)
      const wt = join(dir, "worktree", `wt-${slug}`)
      commitSource(wt, "// clean\n")
      const refused = runAt(wt, ["submit"])
      expect(refused.status).toBe(1)
      expect(refused.stderr).toContain("repo-relative")
      expect(existsSync(outside.marker)).toBe(false)
      expect(leaseStatus(slug)).toBe("claimed")
    } finally {
      rmSync(outside.outside, { recursive: true, force: true })
    }
  })

  test("refuses a hygiene symlink that escapes the worktree without executing it", () => {
    const outside = outsideHygiene()
    try {
      setup((root) => {
        const scripts = join(root, ".agents", "skills", "clean-code-habits", "scripts")
        mkdirSync(scripts, { recursive: true })
        symlinkSync(outside.script, join(scripts, "code-hygiene.sh"))
      })
      const slug = "hygiene-symlink"
      expect(runAt(dir, ["claim", slug, "--agent", "t", "--paths", "."]).status).toBe(0)
      const wt = join(dir, "worktree", `wt-${slug}`)
      commitSource(wt, "// clean\n")
      const refused = runAt(wt, ["submit"])
      expect(refused.status).toBe(1)
      expect(refused.stderr).toContain("inside the repository")
      expect(existsSync(outside.marker)).toBe(false)
      expect(leaseStatus(slug)).toBe("claimed")
    } finally {
      rmSync(outside.outside, { recursive: true, force: true })
    }
  })
})

describe("submit scope refusal prints the exact widening command, and claim --add-paths widens without --force", () => {
  const escapedSetup = (slug: string) => {
    setup()
    expect(runAt(dir, ["claim", slug, "--agent", "t", "--paths", "src/only.ts"]).status).toBe(0)
    const wt = join(dir, "worktree", `wt-${slug}`)
    mkdirSync(join(wt, "src"), { recursive: true })
    writeFileSync(join(wt, "src", "only.ts"), "claimed\n")
    writeFileSync(join(wt, "GLOSSARY.md"), "escaped\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "work"])
    return wt
  }

  test("the refusal names the --add-paths command for the offending files and the re-claim command for the union; running the first recovers the submit with no forced record", () => {
    const wt = escapedSetup("scope-recovery")
    const refused = runAt(wt, ["submit"])
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain("GLOSSARY.md")
    expect(refused.stderr).toContain("coordinator claim scope-recovery --agent=t --add-paths=GLOSSARY.md")
    expect(refused.stderr).toContain("coordinator claim scope-recovery --agent=t --paths=src/only.ts,GLOSSARY.md --force")
    expect(refused.stderr).toContain("submit --force")
    expect(leaseStatus("scope-recovery")).toBe("claimed")
    expect(leasePaths("scope-recovery")).toBe("src/only.ts")

    const widened = runAt(dir, ["claim", "scope-recovery", "--agent", "t", "--add-paths", "GLOSSARY.md"])
    expect(widened.status).toBe(0)
    expect(widened.stdout).toContain("widened wt/scope-recovery")
    expect(leasePaths("scope-recovery")).toBe("src/only.ts,GLOSSARY.md")
    expect(leaseRecord("scope-recovery").forcedOverlap).toBeUndefined()
    expect(leaseStatus("scope-recovery")).toBe("claimed")

    const ok = runAt(wt, ["submit"])
    expect(ok.status).toBe(0)
    expect(ok.stdout).toContain("submitted wt/scope-recovery")
    expect(leaseRecord("scope-recovery").forcedScope).toBeUndefined()
  })

  test("shell-quotes metacharacters in both recovery commands", () => {
    const slug = "scope-quoting"
    const agent = "agent;echo${IFS}AGENT_INJECTED"
    const offending = "x;echo${IFS}INJECTED"
    setup()
    expect(runAt(dir, ["claim", slug, "--agent", agent, "--paths", "src/only.ts"]).status).toBe(0)
    const wt = join(dir, "worktree", `wt-${slug}`)
    mkdirSync(join(wt, "src"), { recursive: true })
    writeFileSync(join(wt, "src", "only.ts"), "claimed\n")
    writeFileSync(join(wt, offending), "not in scope\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "work"])

    const refused = runAt(wt, ["submit"])
    expect(refused.status).toBe(1)
    const addLine = refused.stderr.split("\n").find((line) => line.includes("coordinator claim") && line.includes("--add-paths"))
    const reclaimLine = refused.stderr.split("\n").find((line) => line.includes("coordinator claim") && line.includes("--paths"))
    expect(addLine).toContain("x\\;echo\\$\\{IFS\\}INJECTED")
    expect(addLine).toContain("agent\\;echo\\$\\{IFS\\}AGENT_INJECTED")
    expect(addLine).not.toContain(offending)
    expect(addLine).not.toContain(agent)
    expect(reclaimLine).toContain("x\\;echo\\$\\{IFS\\}INJECTED")
    expect(reclaimLine).toContain("agent\\;echo\\$\\{IFS\\}AGENT_INJECTED")
    expect(reclaimLine).not.toContain(offending)
    expect(reclaimLine).not.toContain(agent)
  })

  test("keeps leading-dash values inside recovery option arguments", () => {
    const slug = "scope-leading-dash"
    setup()
    expect(runAt(dir, ["claim", slug, "--agent=--agent-injected", "--paths", "src/only.ts"]).status).toBe(0)
    const wt = join(dir, "worktree", `wt-${slug}`)
    mkdirSync(join(wt, "src"), { recursive: true })
    writeFileSync(join(wt, "src", "only.ts"), "claimed\n")
    writeFileSync(join(wt, "--force"), "not in scope\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "work"])

    const refused = runAt(wt, ["submit"])
    expect(refused.status).toBe(1)
    const addLine = refused.stderr.split("\n").find((line) => line.includes("coordinator claim") && line.includes("--add-paths"))
    const reclaimLine = refused.stderr.split("\n").find((line) => line.includes("coordinator claim") && line.includes("--paths"))
    expect(addLine).toContain("--agent=--agent-injected")
    expect(addLine).toContain("--add-paths=--force")
    expect(reclaimLine).toContain("--paths=src/only.ts,--force")
  })

  test("--add-paths without --agent preserves the recorded agent, normalizes spellings, and de-duplicates against the claimed paths", () => {
    setup()
    expect(runAt(dir, ["claim", "widen-plain", "--agent", "t", "--paths", "src/only.ts"]).status).toBe(0)
    const widened = runAt(dir, ["claim", "widen-plain", "--add-paths=./docs/extra.md,docs/extra.md,src/only.ts"])
    expect(widened.status).toBe(0)
    expect(leasePaths("widen-plain")).toBe("src/only.ts,docs/extra.md")
    expect(leaseRecord("widen-plain").agent).toBe("t")
    expect(leaseRecord("widen-plain").createdAt).toBeDefined()
  })

  test("--add-paths refuses a lease that does not exist, and --paths with --add-paths together", () => {
    setup()
    const missing = runAt(dir, ["claim", "not-claimed", "--agent", "t", "--add-paths", "docs/x.md"])
    expect(missing.status).toBe(1)
    expect(missing.stderr).toContain("no lease for not-claimed to widen")
    expect(leaseRecord("not-claimed")).toBeUndefined()

    expect(runAt(dir, ["claim", "both-flags", "--agent", "t", "--paths", "src/a.ts"]).status).toBe(0)
    const both = runAt(dir, ["claim", "both-flags", "--agent", "t", "--paths", "src/b.ts", "--add-paths", "src/c.ts"])
    expect(both.status).toBe(1)
    expect(both.stderr).toContain("--paths and --add-paths cannot be used together")
    expect(leasePaths("both-flags")).toBe("src/a.ts")
  })

  test("--add-paths refuses a submitted lease and leaves its paths untouched", () => {
    setup()
    expect(runAt(dir, ["claim", "already-submitted", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-already-submitted")
    writeFileSync(join(wt, "work.txt"), "work\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "work"])
    expect(runAt(wt, ["submit"]).status).toBe(0)

    const refused = runAt(dir, ["claim", "already-submitted", "--agent", "t", "--add-paths", "docs/x.md"])
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain("--add-paths only widens a claimed lease")
    expect(leasePaths("already-submitted")).toBe(".")
    expect(leaseStatus("already-submitted")).toBe("submitted")
  })

  test("--add-paths is overlap-checked against live leases and logs no forced overlap on refusal", () => {
    setup()
    expect(runAt(dir, ["claim", "neighbor-a", "--agent", "t", "--paths", "src/a.ts"]).status).toBe(0)
    expect(runAt(dir, ["claim", "neighbor-b", "--agent", "t", "--paths", "src/b.ts"]).status).toBe(0)

    const refused = runAt(dir, ["claim", "neighbor-b", "--agent", "t", "--add-paths", "src/a.ts"])
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain("path overlap with neighbor-a")
    expect(leasePaths("neighbor-b")).toBe("src/b.ts")
    expect(leaseRecord("neighbor-b").forcedOverlap).toBeUndefined()
  })
})
