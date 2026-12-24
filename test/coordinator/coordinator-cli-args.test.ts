import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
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

const run = (dir: string, args: string[], env: Record<string, string> = {}) =>
  spawnSync(SCRIPT, args, { cwd: dir, encoding: "utf8", env: { ...GIT_ENV, ...env } })

let dir = ""

const setup = () => {
  dir = mkdtempSync(join(tmpdir(), "coordinator-cli-args-"))
  git(dir, ["init", "-q", "-b", "dev"])
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", scripts: { check: "true" } }) + "\n")
  mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
  writeFileSync(join(dir, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
  writeFileSync(join(dir, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}\n')
  git(dir, ["add", "-A"])
  git(dir, ["commit", "-q", "-m", "initial"])
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ""
})

const leases = () => JSON.parse(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8")).leases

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

describe("coordinator saved", () => {
  const savedRef = "refs/coordinator/saved/demo-1797000000"

  test("saved --bogus exits 1 naming the unknown option", () => {
    setup()
    const result = run(dir, ["saved", "--bogus"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("--bogus")
  })

  test("saved --help prints usage and exits 0", () => {
    setup()
    const result = run(dir, ["saved", "--help"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("usage: coordinator saved [--json]")
  })

  test("saved with no preserved refs reports none and exits 0", () => {
    setup()
    const result = run(dir, ["saved"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("no preserved uncommitted-work refs")
    const json = run(dir, ["saved", "--json"])
    expect(json.status).toBe(0)
    expect(JSON.parse(json.stdout)).toEqual({ count: 0, refs: [] })
  })

  test("saved lists a preserved ref with its recovery command and never deletes it", () => {
    setup()
    const sha = git(dir, ["rev-parse", "HEAD"]).trim()
    git(dir, ["update-ref", savedRef, sha])
    const result = run(dir, ["saved"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("1 preserved uncommitted-work ref(s)")
    expect(result.stdout).toContain("git stash apply " + savedRef)
    expect(git(dir, ["for-each-ref", "--format=%(objectname)", savedRef]).trim()).toBe(sha)
  })

  test("saved --json frames the ref name, slug, save epoch and sha", () => {
    setup()
    const sha = git(dir, ["rev-parse", "HEAD"]).trim()
    git(dir, ["update-ref", savedRef, sha])
    const result = run(dir, ["saved", "--json"])
    expect(result.status).toBe(0)
    const body = JSON.parse(result.stdout)
    expect(body.count).toBe(1)
    expect(body.refs[0]).toMatchObject({
      ref: savedRef,
      name: "demo-1797000000",
      slug: "demo",
      epoch: 1797000000,
      sha,
    })
  })
})

describe("coordinator top-level help", () => {
  test("the usage line advertises every supported subcommand", () => {
    setup()
    const result = run(dir, ["--help"])
    expect(result.status).toBe(0)
    const usage = result.stdout.split("\n")[0] ?? ""
    const listed = /^usage: coordinator <([^>]+)>/.exec(usage)?.[1]?.split("|") ?? []
    // Each of these is dispatched and carries its own help line; the summary must not hide one
    // (recover was dispatched and documented while missing from the usage line).
    const supported = [
      "claim",
      "pickup",
      "heartbeat",
      "submit",
      "land",
      "release",
      "merge-next",
      "merge-done",
      "merge-abort",
      "merge-status",
      "await-merge",
      "migrate-worktree-dir",
      "recover",
      "status",
      "queue",
      "checklist",
      "doctor",
      "identify",
      "peers",
      "saved",
      "feedback",
    ]
    expect([...listed].sort()).toEqual([...supported].sort())
  })

  test("submit and land summaries advertise the --no-hygiene escape", () => {
    setup()
    const result = run(dir, ["--help"])
    expect(result.status).toBe(0)
    // Both subcommands accept it (submit [--force] [--no-hygiene], land [--wait] [--force]
    // [--no-hygiene]) and docs/parallel-work.md promises it as the way past a hygiene block;
    // the top-level summary must not hide it.
    expect(result.stdout).toContain("submit [--force] [--no-hygiene]")
    expect(result.stdout).toContain("land [--wait] [--force] [--no-hygiene]")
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

  test("claim -- ends option parsing so a dash-leading task word is claimable", () => {
    setup()
    const result = run(dir, ["claim", "--agent", "bob", "--paths", "src/x", "--", "-dash", "task"])
    expect(result.status).toBe(0)
    expect(Object.keys(leases())).toEqual(["dash-task"])
  })

  test("claim -- keeps a flag-looking word after it as task text", () => {
    setup()
    const result = run(dir, ["claim", "task", "--agent", "bob", "--paths", "src/x", "--", "--force"])
    expect(result.status).toBe(0)
    expect(Object.keys(leases())).toEqual(["task-force"])
  })

  test("claim -- still rejects an empty positional", () => {
    setup()
    const result = run(dir, ["claim", "task", "--agent", "bob", "--paths", "src/x", "--", ""])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("error: empty argument")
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

  test("merge-next --target with an empty value exits 1 instead of falling back to no target", () => {
    setup()
    const spawned = run(dir, ["merge-next", "--target", ""])
    expect(spawned.status).toBe(1)
    expect(spawned.stderr).toContain("--target requires a value")
    expect(spawned.stdout).not.toContain("no submitted tasks")
  })

  test("merge-next with an empty positional exits 1 instead of falling back to no target", () => {
    setup()
    const spawned = run(dir, ["merge-next", ""])
    expect(spawned.status).toBe(1)
    expect(spawned.stderr).toContain("empty argument")
    expect(spawned.stdout).not.toContain("no submitted tasks")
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

  test("space-form empty values exit 1 like their = forms (claim/heartbeat/identify/checklist)", () => {
    setup()
    const agent = run(dir, ["claim", "task", "--agent", "", "--paths", "src"])
    expect(agent.status).toBe(1)
    expect(agent.stderr).toContain("--agent requires a value")
    expect(leases()).toEqual({})
    const paths = run(dir, ["claim", "task", "--agent", "bob", "--paths", ""])
    expect(paths.status).toBe(1)
    expect(paths.stderr).toContain("--paths requires a value")
    expect(leases()).toEqual({})
    const hb = run(dir, ["heartbeat", "--slug", ""])
    expect(hb.status).toBe(1)
    expect(hb.stderr).toContain("--slug requires a value")
    const id = run(dir, ["identify", "sess1", "--slug", ""])
    expect(id.status).toBe(1)
    expect(id.stderr).toContain("--slug requires a value")
    const cl = run(dir, ["checklist", "--slug", ""])
    expect(cl.status).toBe(1)
    expect(cl.stderr).toContain("--slug needs a value")
  })

  test("heartbeat --note with an empty value stays allowed in both forms", () => {
    setup()
    expect(run(dir, ["claim", "s1", "--agent", "t", "--paths", "src/x"]).status).toBe(0)
    expect(run(dir, ["heartbeat", "--slug", "s1", "--note", ""]).status).toBe(0)
    expect(run(dir, ["heartbeat", "--slug", "s1", "--note="]).status).toBe(0)
  })

  test("coordinator with an empty command exits 1, unlike no arguments at all", () => {
    setup()
    const empty = run(dir, [""])
    expect(empty.status).toBe(1)
    expect(empty.stderr).toContain("error: empty command")
    const none = run(dir, [])
    expect(none.status).toBe(0)
    expect(`${none.stdout}${none.stderr}`).toContain("usage: coordinator")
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

describe("coordinator duplicate valued-flag validation", () => {
  test("claim with a duplicated --agent exits 1 and creates no lease (space and = forms)", () => {
    setup()
    const space = run(dir, ["claim", "task", "--agent", "a", "--agent", "b", "--paths", "src"])
    expect(space.status).toBe(1)
    expect(space.stderr).toContain("--agent given twice")
    expect(leases()).toEqual({})
    const mixed = run(dir, ["claim", "task", "--agent", "a", "--agent=b", "--paths", "src"])
    expect(mixed.status).toBe(1)
    expect(mixed.stderr).toContain("--agent given twice")
    expect(leases()).toEqual({})
  })

  test("claim with a duplicated --paths exits 1 and creates no lease", () => {
    setup()
    const result = run(dir, ["claim", "task", "--agent", "a", "--paths", "src/x", "--paths", "src/y"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("--paths given twice")
    expect(leases()).toEqual({})
  })

  test("pickup with a duplicated --agent exits 2 and leaves the lease agent unchanged", () => {
    setup()
    const claimed = run(dir, ["claim", "s1", "--agent", "orig", "--paths", "src/x"])
    expect(claimed.status).toBe(0)
    const result = run(dir, ["pickup", "s1", "--agent", "a", "--agent", "b"])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("--agent given twice")
    expect(leases().s1.agent).toBe("orig")
  })

  test("heartbeat with a duplicated --note or --slug exits 2", () => {
    setup()
    const claimed = run(dir, ["claim", "s1", "--agent", "orig", "--paths", "src/x"])
    expect(claimed.status).toBe(0)
    const note = run(dir, ["heartbeat", "--slug", "s1", "--note", "n1", "--note", "n2"])
    expect(note.status).toBe(2)
    expect(note.stderr).toContain("--note given twice")
    const slug = run(dir, ["heartbeat", "--slug", "s1", "--slug", "s1"])
    expect(slug.status).toBe(2)
    expect(slug.stderr).toContain("--slug given twice")
  })

  test("identify with a duplicated --slug exits 2", () => {
    setup()
    const claimed = run(dir, ["claim", "s1", "--agent", "orig", "--paths", "src/x"])
    expect(claimed.status).toBe(0)
    const result = run(dir, ["identify", "ses_1", "--slug", "s1", "--slug", "s1"])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("--slug given twice")
  })

  test("identify with a duplicated --transfer exits 2", () => {
    setup()
    const claimed = run(dir, ["claim", "s1", "--agent", "orig", "--paths", "src/x"])
    expect(claimed.status).toBe(0)
    const result = run(dir, ["identify", "ses_1", "--slug", "s1", "--transfer", "--transfer"])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("--transfer given twice")
  })

  test("identify --transfer moves the merge owner; a bare identify leaves it alone", () => {
    setup()
    const claimed = run(dir, ["claim", "s1", "--agent", "orig", "--paths", "src/x"])
    expect(claimed.status).toBe(0)
    const plain = run(dir, ["identify", "ses_1", "--slug", "s1"])
    expect(plain.status).toBe(0)
    expect(leases().s1.mergeOwner).toBeUndefined()
    // A handoff names the successor explicitly; the old session stays the messaging address
    // only until this write, and the merge-turn owner moves atomically with it.
    const transfer = run(dir, ["identify", "ses_2", "--slug", "s1", "--transfer"])
    expect(transfer.status).toBe(0)
    expect(transfer.stdout).toContain("transferred merge ownership of s1 to ses_2")
    expect(leases().s1.mergeOwner).toBe("ses_2")
    expect(leases().s1.mergeOwnerAt).toBeString()
    expect(leases().s1.session).toBe("ses_2")
  })

  test("checklist with a duplicated --slug exits 1", () => {
    setup()
    const result = run(dir, ["checklist", "--slug", "a", "--slug", "b"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("--slug given twice")
  })

  test("await-merge with a duplicated --timeout exits 1", () => {
    setup()
    const result = run(dir, ["await-merge", "--timeout", "5", "--timeout", "9"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("--timeout given twice")
  })

  test("merge-next with a duplicated --target exits 1 before any lease lookup", () => {
    setup()
    const result = run(dir, ["merge-next", "--target", "aaa", "--target", "bbb"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("--target given twice")
    expect(result.stderr).not.toContain("no lease")
  })
})

describe("coordinator flag-eaten value validation", () => {
  test("pickup --agent with a flag-like value exits 2 before the reclaiming print", () => {
    setup()
    const claimed = run(dir, ["claim", "s1", "--agent", "orig", "--paths", "src/x"])
    expect(claimed.status).toBe(0)
    const result = run(dir, ["pickup", "s1", "--agent", "--bogus"])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("--agent requires a value")
    expect(result.stdout).not.toContain("reclaiming")
    expect(leases().s1.agent).toBe("orig")
  })

  test("pickup --agent with an empty value exits 2 in both forms and leaves the lease unchanged", () => {
    setup()
    const claimed = run(dir, ["claim", "s1", "--agent", "orig", "--paths", "src/x"])
    expect(claimed.status).toBe(0)
    for (const args of [
      ["pickup", "s1", "--agent="],
      ["pickup", "s1", "--agent", ""],
    ]) {
      const result = run(dir, args)
      expect(result.status).toBe(2)
      expect(result.stderr).toContain("--agent requires a value")
      expect(result.stdout).not.toContain("reclaiming")
      expect(leases().s1.agent).toBe("orig")
    }
  })

  test("checklist in human mode names an unmatched slug instead of printing nothing", () => {
    setup()
    writeFileSync(
      join(dir, ".goal-loop/coordinator/advancement.jsonl"),
      JSON.stringify({ slug: "other-slug", verdict: "yes", checks: [] }) + "\n",
    )
    const unmatched = run(dir, ["checklist", "--slug", "no-such-slug"])
    expect(unmatched.status).toBe(0)
    expect(unmatched.stdout).toContain("advancement: no checklist records for no-such-slug")
    const json = run(dir, ["checklist", "--slug", "no-such-slug", "--json"])
    expect(json.status).toBe(0)
    expect(JSON.parse(json.stdout)).toEqual([])
  })

  test("checklist in human mode on an empty ledger says no records yet", () => {
    setup()
    writeFileSync(join(dir, ".goal-loop/coordinator/advancement.jsonl"), "")
    const result = run(dir, ["checklist"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("advancement: no checklist records yet")
  })

  test("heartbeat --note with a flag-like value exits 1", () => {
    setup()
    const claimed = run(dir, ["claim", "s1", "--agent", "orig", "--paths", "src/x"])
    expect(claimed.status).toBe(0)
    const result = run(dir, ["heartbeat", "--slug", "s1", "--note", "--slug"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("--note requires a value")
  })

  test("heartbeat --note <v> still records the activity note", () => {
    setup()
    const claimed = run(dir, ["claim", "s1", "--agent", "orig", "--paths", "src/x"])
    expect(claimed.status).toBe(0)
    const result = run(dir, ["heartbeat", "--slug", "s1", "--note", "hello"])
    expect(result.status).toBe(0)
    expect(leases().s1.activity).toBe("hello")
  })

  test("identify --slug with a flag-like value exits 1", () => {
    setup()
    const claimed = run(dir, ["claim", "s1", "--agent", "orig", "--paths", "src/x"])
    expect(claimed.status).toBe(0)
    const result = run(dir, ["identify", "ses_1", "--slug", "--bogus"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("--slug requires a value")
  })
})

describe("coordinator await-merge timeout bounds", () => {
  test("await-merge --timeout rejects a value too long for bash arithmetic", () => {
    setup()
    const result = run(dir, ["await-merge", "--timeout", "99999999999999999999999"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("--timeout must be a non-negative integer")
  })

  test("await-merge --timeout with a small value still exits 0 when the lock is clear", () => {
    setup()
    const result = run(dir, ["await-merge", "--timeout", "1"])
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout).mergeInProgress).toBe(false)
  })
})

describe("coordinator sole-help validation", () => {
  test("claim --help with extra arguments exits 1 in either order", () => {
    setup()
    const first = run(dir, ["claim", "--help", "extra"])
    expect(first.status).toBe(1)
    expect(first.stderr).toContain("must be the only argument")
    const second = run(dir, ["claim", "task", "--agent", "a", "--help"])
    expect(second.status).toBe(1)
    expect(second.stderr).toContain("must be the only argument")
    expect(leases()).toEqual({})
  })

  test("claim --help alone prints usage and exits 0", () => {
    setup()
    const result = run(dir, ["claim", "--help"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("usage: coordinator claim")
  })

  test("doctor --help extra exits 2", () => {
    setup()
    const result = run(dir, ["doctor", "--help", "extra"])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("must be the only argument")
  })

  test("peers --help extra exits 2", () => {
    setup()
    const result = run(dir, ["peers", "--help", "extra"])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("must be the only argument")
  })

  test("status --help --json exits 1", () => {
    setup()
    const result = run(dir, ["status", "--help", "--json"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("must be the only argument")
  })

  test("queue --json --help exits 1", () => {
    setup()
    const result = run(dir, ["queue", "--json", "--help"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("must be the only argument")
  })

  test("merge-done some-slug --help exits 1", () => {
    setup()
    const result = run(dir, ["merge-done", "some-slug", "--help"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("must be the only argument")
  })

  test("submit --force --help exits 1", () => {
    setup()
    const result = run(dir, ["submit", "--force", "--help"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("must be the only argument")
  })

  test("top-level --help extra exits 1 with usage on stderr", () => {
    setup()
    const result = run(dir, ["--help", "extra"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("must be the only argument")
    expect(result.stderr).toContain("usage: coordinator")
  })

  test("top-level --help alone prints usage and exits 0", () => {
    setup()
    const result = run(dir, ["--help"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("usage: coordinator")
  })
})

describe("coordinator empty positional validation", () => {
  // Like merge-next's empty positional: an empty word must be rejected, not
  // swallowed as "no argument yet" so the following word silently takes its
  // place and the command runs anyway.
  test("an empty first positional exits instead of letting the next word take its place", () => {
    setup()
    expect(run(dir, ["claim", "s1", "--agent", "orig", "--paths", "src/x"]).status).toBe(0)

    const pickup = run(dir, ["pickup", "", "s1", "--agent", "new"])
    expect(pickup.status).toBe(2)
    expect(pickup.stderr).toContain("error: empty argument")
    expect(leases().s1.agent).toBe("orig")

    const release = run(dir, ["release", "", "s1"])
    expect(release.status).toBe(1)
    expect(release.stderr).toContain("error: empty argument")
    expect(leases().s1.status).toBe("claimed")

    const done = run(dir, ["merge-done", "", "s1"])
    expect(done.status).toBe(1)
    expect(done.stderr).toContain("error: empty argument")

    const abort = run(dir, ["merge-abort", "", "s1"])
    expect(abort.status).toBe(1)
    expect(abort.stderr).toContain("error: empty argument")

    const identify = run(dir, ["identify", "", "ses_1", "--slug", "s1"])
    expect(identify.status).toBe(2)
    expect(identify.stderr).toContain("error: empty argument")
    expect(leases().s1.session ?? "").toBe("")

    const claim = run(dir, ["claim", "", "my-task", "--agent", "bob", "--paths", "src/y"])
    expect(claim.status).toBe(1)
    expect(claim.stderr).toContain("error: empty argument")
    expect(leases()["my-task"]).toBeUndefined()
  })

  test("an empty word in the middle of claim's task exits 1 and claims nothing", () => {
    setup()
    const result = run(dir, ["claim", "my", "", "task", "--agent", "bob", "--paths", "src/y"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("error: empty argument")
    expect(leases()).toEqual({})
  })

  test("commands with no positional name an empty argument instead of a blank option", () => {
    setup()
    const cases: Array<[string[], number]> = [
      [["status", ""], 1],
      [["queue", ""], 1],
      [["checklist", ""], 1],
      [["doctor", ""], 2],
      [["peers", ""], 2],
      [["recover", ""], 1],
      [["merge-status", ""], 1],
      [["await-merge", "", "--timeout", "1"], 1],
      [["migrate-worktree-dir", ""], 1],
      [["heartbeat", ""], 2],
      [["submit", ""], 1],
    ]
    for (const [args, status] of cases) {
      const result = run(dir, args)
      expect(result.status).toBe(status)
      expect(result.stderr).toContain("error: empty argument")
    }
  })
})

// `coordinator feedback` is the capture half of the agent feedback channel: it turns one
// quoted report plus local context (branch, lease, session, failing command) into a backlog
// item with provenance. The real backlog script is exercised in test/script/backlog-harvest;
// here a fake `bun` on PATH records exactly what the wrapper hands it, pinning the JSON contract.
describe("coordinator feedback", () => {
  let captureDir = ""
  let binDir = ""

  // XDG_STATE_HOME keeps the inbox fallback inside this test's scratch, never the real ~/.local/state.
  const feedbackEnv = () => ({ CAPTURE_DIR: captureDir, XDG_STATE_HOME: join(captureDir, "state"), PATH: `${binDir}:${process.env.PATH ?? ""}` })
  const runFeedback = (args: string[]) => run(dir, args, feedbackEnv())
  const captured = (): { argv: string[]; item: Record<string, unknown> } => ({
    argv: readFileSync(join(captureDir, "argv"), "utf8").trim().split("\n"),
    item: JSON.parse(readFileSync(join(captureDir, "stdin"), "utf8")) as Record<string, unknown>,
  })

  const setupFeedback = () => {
    setup()
    captureDir = mkdtempSync(join(tmpdir(), "coordinator-feedback-capture-"))
    binDir = mkdtempSync(join(tmpdir(), "coordinator-feedback-bin-"))
    mkdirSync(join(dir, "script", "diag"), { recursive: true })
    writeFileSync(join(dir, "script", "diag", "backlog-harvest.ts"), "// fixture entry point\n")
    const fakeBun = join(binDir, "bun")
    writeFileSync(fakeBun, '#!/usr/bin/env bash\nprintf \'%s\\n\' "$@" > "$CAPTURE_DIR/argv"\ncat > "$CAPTURE_DIR/stdin"\nprintf \'backlog add: added fixture\\n\'\n')
    chmodSync(fakeBun, 0o755)
  }

  afterEach(() => {
    for (const scratch of [captureDir, binDir]) if (scratch) rmSync(scratch, { recursive: true, force: true })
    captureDir = ""
    binDir = ""
  })

  test("files one agent item with provenance from the main checkout", () => {
    setupFeedback()
    const result = runFeedback(["feedback", "merge-next hangs on dirty main", "--priority", "2", "--command", "coordinator merge-next --wait"])
    expect(result.status).toBe(0)
    const { argv, item } = captured()
    expect(argv).toEqual([join(dir, "script", "diag", "backlog-harvest.ts"), "--root", dir, "--add", "-"])
    const id = String(item.id)
    expect(id).toMatch(/^feedback-merge-next-hangs-on-dirty-main-[0-9a-f]{12}$/)
    expect(item).toMatchObject({
      id,
      title: "merge-next hangs on dirty main",
      category: "feedback",
      priority: 2,
      status: "open",
      finding: "merge-next hangs on dirty main",
      source: "agent",
      reporter: "main",
      dedupeKeys: [id],
    })
    expect(String(item.context)).toContain("branch=dev")
    expect(String(item.context)).toContain(`cwd=${dir}`)
    expect(String(item.context)).toContain("command=coordinator merge-next --wait")
    expect(String(item.improvement)).toContain("coordinator merge-next --wait")
  })

  test("reads the lease, agent and session from a wt/<slug> branch and reminds to commit the ledger", () => {
    setupFeedback()
    writeFileSync(
      join(dir, ".goal-loop/coordinator/state.json"),
      JSON.stringify({ version: 1, leases: { foo: { agent: "t", session: "ses_x", status: "claimed" } }, mergeLock: null }) + "\n",
    )
    git(dir, ["checkout", "-q", "-b", "wt/foo"])
    const result = runFeedback(["feedback", "the witness cache never expires"])
    expect(result.status).toBe(0)
    const { argv, item } = captured()
    expect(item.reporter).toBe("foo")
    expect(String(item.context)).toContain("agent=t")
    expect(String(item.context)).toContain("session=ses_x")
    // The backlog is coordination state of the main checkout: a wt branch files there.
    expect(argv).toEqual([join(dir, "script", "diag", "backlog-harvest.ts"), "--root", dir, "--add", "-"])
    expect(result.stdout).toContain("main checkout ledger")
  })

  test("cuts a long id at a word boundary instead of mid-word", () => {
    setupFeedback()
    const text = "goal-loop: coordinator feedback cannot file an item in a project checkout"
    runFeedback(["feedback", text])
    const id = String(captured().item.id)
    const stem = id.slice("feedback-".length, id.lastIndexOf("-"))
    const words = text.toLowerCase().split(/[^a-z0-9]+/)
    // Every dash-separated segment is a whole word of the report: no `checko` or `in-every-w`.
    for (const segment of stem.split("-")) expect(words).toContain(segment)
  })

  test("refuses a bad priority and empty text", () => {
    setupFeedback()
    expect(runFeedback(["feedback", "x", "--priority", "9"]).status).toBe(2)
    expect(runFeedback(["feedback", "   "]).status).toBe(1)
  })

  test("falls back to the main checkout when the current checkout lacks the backlog script", () => {
    setupFeedback()
    // Simulate the reported case: a worktree carries the coordinator bin but not the
    // backlog-harvest script. Feedback should resolve the script from the main checkout.
    git(dir, ["add", "script/diag/backlog-harvest.ts"])
    git(dir, ["commit", "-q", "-m", "add backlog-harvest fixture"])
    const wt = join(dir, "worktree", "wt-foo")
    mkdirSync(join(dir, "worktree"), { recursive: true })
    git(dir, ["worktree", "add", "-q", "-b", "wt/foo", wt, "dev"])
    rmSync(join(wt, "script", "diag", "backlog-harvest.ts"))
    const result = spawnSync(SCRIPT, ["feedback", "falls back to main"], {
      cwd: wt,
      encoding: "utf8",
      env: { ...GIT_ENV, ...feedbackEnv() },
    })
    expect(result.status).toBe(0)
    const { argv, item } = captured()
    // Resolved to the main checkout's copy (not the missing worktree copy), and the
    // ledger root is the main checkout too: a write into the worktree copy dies with it.
    expect(argv).toEqual([join(dir, "script", "diag", "backlog-harvest.ts"), "--root", dir, "--add", "-"])
    expect(item.reporter).toBe("foo")
    expect(item.finding).toBe("falls back to main")
  })

  test("records in the per-machine inbox when no backlog-harvest script exists anywhere", () => {
    setupFeedback()
    // Remove the script from both the checkout and the main root candidate (same dir here),
    // and run via a copied coordinator whose bin-dir fallback is also empty, so no candidate exists.
    rmSync(join(dir, "script", "diag", "backlog-harvest.ts"))
    const fakeBinRoot = mkdtempSync(join(tmpdir(), "coordinator-feedback-nobin-"))
    const fakePkgBin = join(fakeBinRoot, "packages", "coordinator", "bin")
    mkdirSync(fakePkgBin, { recursive: true })
    const fakeScript = join(fakePkgBin, "coordinator")
    // Copy the real coordinator so BASH_SOURCE resolves inside fakeBinRoot (no ../../../script/diag/backlog-harvest.ts).
    writeFileSync(fakeScript, readFileSync(SCRIPT, "utf8"))
    chmodSync(fakeScript, 0o755)
    const result = spawnSync(fakeScript, ["feedback", "nowhere", "--command", "coordinator land"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...GIT_ENV, ...feedbackEnv() },
    })
    // No harvester is not a dead end: the report goes to the inbox goal-loop drains.
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("feedback recorded in")
    const inbox = join(captureDir, "state", "goal-loop", "feedback.jsonl")
    const entry = JSON.parse(readFileSync(inbox, "utf8").trim()) as Record<string, unknown>
    expect(entry.text).toBe("nowhere")
    expect(entry.project).toBe(dir)
    expect(entry.command).toBe("coordinator land")
    expect(typeof entry.at).toBe("string")
    expect(existsSync(join(captureDir, "argv"))).toBe(false)
    rmSync(fakeBinRoot, { recursive: true, force: true })
  })

  test("rejects a second positional argument instead of guessing which text to file", () => {
    setupFeedback()
    const result = runFeedback(["feedback", "first", "second"])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("quote the whole feedback text")
  })

  test("a flag after --command is refused instead of swallowed as the command", () => {
    setupFeedback()
    const result = runFeedback(["feedback", "--command", "--priority", "2"])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("error: --command requires a value")
    expect(existsSync(join(captureDir, "argv"))).toBe(false)
  })

  test("different texts that slug the same get different ids, while a repeat keeps its id", () => {
    setupFeedback()
    const prefix = "merge-next hangs when the main checkout has an untracked file that the fast-forward would "
    runFeedback(["feedback", `${prefix}overwrite`])
    const first = captured().item
    runFeedback(["feedback", `${prefix}replace`])
    const second = captured().item
    expect(first.id).not.toBe(second.id)

    // Non-ASCII text slugs to one fallback word; the content hash still separates the reports.
    runFeedback(["feedback", "命令失败：无法读取配置"])
    const firstCjk = captured().item
    runFeedback(["feedback", "计时器溢出：延迟立即触发"])
    const secondCjk = captured().item
    expect(firstCjk.id).not.toBe(secondCjk.id)

    // Same text is the same id: filing it again updates the item instead of duplicating it.
    runFeedback(["feedback", "the witness cache never expires"])
    const repeat = captured().item
    runFeedback(["feedback", "the witness cache never expires"])
    expect(captured().item.id).toBe(repeat.id)
  })
})
