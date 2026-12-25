import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"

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

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
const fixture = (hygieneBody?: string) => {
  const dir = mkdtempSync(join(tmpdir(), "adv-check-"))
  scratchDirs.push(dir)
  git(dir, "init", "-q")
  mkdirSync(join(dir, "docs"), { recursive: true })
  mkdirSync(join(dir, "script", "gate"), { recursive: true })
  mkdirSync(join(dir, "test"), { recursive: true })
  writeFileSync(join(dir, "docs", "changelog.html"), "<html></html>\n")
  writeFileSync(join(dir, "script", "gate", "one.ts"), "export {}\n")
  writeFileSync(join(dir, "script", "gate", "README.md"), "# gate\n")
  writeFileSync(join(dir, "test", "existing.test.ts"), "test('old', () => {})\ntest('older', () => {})\n")
  writeFileSync(join(dir, "test", "README.md"), "# tests\n")
  writeHygieneScript(dir, hygieneBody)
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "old")
  const old = git(dir, "rev-parse", "HEAD")
  writeFileSync(join(dir, "docs", "changelog.html"), "<!-- behavior-change: my-lease — advances X. -->\n")
  writeFileSync(join(dir, "test", "new.test.ts"), "test('new', () => {})\n")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "new")
  return { dir, old, next: git(dir, "rev-parse", "HEAD") }
}

const run = (dir: string, old: string, next: string, slug: string, green: string, extra: Record<string, string> = {}) =>
  JSON.parse(execFileSync("bash", [helper, dir, old, next, slug, green], { encoding: "utf8", env: { ...env, ...extra } }))

const okMap = (rec: any) => Object.fromEntries(rec.checks.map((c: any) => [c.id, c.ok]))

// Commit a minimal clean-code hygiene script; the `cleancode` item runs it on touched source paths.
const writeHygieneScript = (dir: string, body = "#!/usr/bin/env bash\nexit 0\n") => {
  const scripts = join(dir, ".agents", "skills", "clean-code-habits", "scripts")
  mkdirSync(scripts, { recursive: true })
  writeFileSync(join(scripts, "code-hygiene.sh"), body)
}

// Point the cleancode gate at a skill/script and commit a standard advancing change.
const writeCleancodeConfig = (dir: string, config: unknown) => {
  mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
  writeFileSync(join(dir, ".goal-loop", "coordinator", "config.json"), JSON.stringify(config))
}

const writeSkillScript = (dir: string, skill: string, rel: string, body: string) => {
  const target = join(dir, ".agents", "skills", skill, rel)
  mkdirSync(join(target, ".."), { recursive: true })
  writeFileSync(target, body)
}

const writeOutsideHygiene = () => {
  const dir = mkdtempSync(join(tmpdir(), "adv-outside-"))
  scratchDirs.push(dir)
  const marker = join(dir, "executed")
  const script = join(dir, "hygiene.sh")
  writeFileSync(script, `#!/usr/bin/env bash\nprintf executed > '${marker}'\n`)
  return { dir, marker, script }
}

const commitAdvance = (dir: string) => {
  writeFileSync(join(dir, "docs", "changelog.html"), "<!-- behavior-change: my-lease — advances X. -->\n")
  writeFileSync(join(dir, "test", "new.test.ts"), "test('new', () => {})\n")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "new")
  return git(dir, "rev-parse", "HEAD")
}

const coord = join(import.meta.dir, "..", "bin", "coordinator")
const runCoord = (cwd: string, args: string[], extra: Record<string, string> = {}) =>
  spawnSync("bash", [coord, ...args], { cwd, encoding: "utf8", env: { ...env, ...extra } })

const mergeFixture = () => {
  const dir = mkdtempSync(join(tmpdir(), "adv-merge-"))
  scratchDirs.push(dir)
  git(dir, "init", "-q", "-b", "dev")
  writeFileSync(join(dir, "package.json"), '{"name":"fixture","scripts":{"check":"true"}}\n')
  for (const p of ["docs", "test", "script/gate", ".goal-loop/coordinator"]) {
    mkdirSync(join(dir, p), { recursive: true })
  }
  writeFileSync(join(dir, "docs/changelog.html"), "<html><body></body></html>\n")
  writeFileSync(join(dir, "test/base.test.ts"), "test('base', () => {})\n")
  writeFileSync(join(dir, "script/gate/one.ts"), "export {}\n")
  writeHygieneScript(dir)
  writeFileSync(join(dir, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
  writeFileSync(join(dir, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}\n')
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "initial")
  return dir
}

const submitLease = (dir: string, slug: string, files: Record<string, string>) => {
  expect(runCoord(dir, ["claim", slug, "--agent", "t", "--paths", "."]).status).toBe(0)
  const wt = join(dir, "worktree", `wt-${slug}`)
  for (const [rel, content] of Object.entries(files)) {
    const target = join(wt, rel)
    mkdirSync(join(target, ".."), { recursive: true })
    writeFileSync(target, content)
  }
  git(wt, "add", "-A")
  git(wt, "commit", "-qm", `work for ${slug}`)
  expect(runCoord(wt, ["submit"]).status).toBe(0)
  return wt
}

describe("merge-next advancement gate", () => {
  test("an advancing lease lands and records a yes verdict", () => {
    const dir = mergeFixture()
    const wt = submitLease(dir, "good-lease", {
      "docs/changelog.html": "<!-- behavior-change: good-lease — advances the fixture. -->\n",
      "test/new.test.ts": "test('new', () => {})\n",
    })
    const result = runCoord(wt, ["merge-next"], { COORDINATOR_CHECK_CMD: "true" })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain("advancement: yes")
    const ledger = readFileSync(join(dir, ".goal-loop/coordinator/advancement.jsonl"), "utf8")
    expect(JSON.parse(ledger.trim()).verdict).toBe("yes")
  })

  test("an undeclared lease is refused before dev moves and records a no verdict", () => {
    const dir = mergeFixture()
    const wt = submitLease(dir, "bad-lease", { "test/new.test.ts": "test('new', () => {})\n" })
    const result = runCoord(wt, ["merge-next"], { COORDINATOR_CHECK_CMD: "true" })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("advancement checklist is NO")
    // The refusal names the file (and line) to edit and does not send the agent through a re-submit.
    expect(result.stderr).toContain("docs/changelog.html:")
    expect(result.stderr).toContain("coordinator merge-next")
    expect(result.stderr).not.toContain("re-submit, then")
    const state = JSON.parse(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8"))
    expect(state.leases["bad-lease"].status).toBe("submitted")
    expect(git(dir, "ls-tree", "-r", "--name-only", "dev", "--", "test/new.test.ts")).toBe("")
    const ledger = readFileSync(join(dir, ".goal-loop/coordinator/advancement.jsonl"), "utf8")
    expect(JSON.parse(ledger.trim()).verdict).toBe("no")
  })

  test("a looped advancement checklist produces no verdict and refuses instead of landing", () => {
    const dir = mergeFixture()
    const wt = submitLease(dir, "loop-adv-bin", {
      "docs/changelog.html": "<!-- behavior-change: loop-adv-bin — advances the fixture. -->\n",
      "test/new.test.ts": "test('new', () => {})\n",
    })
    // Run a copied coordinator whose sibling advancement-checklist is a self-loop: the gate
    // triggers (changelog + test present) but the checklist yields no JSON at all. Empty
    // verdict must fail closed, not fall through to the fast-forward.
    const copyBin = mkdtempSync(join(tmpdir(), "adv-copybin-"))
    const srcBin = join(import.meta.dir, "..", "bin")
    for (const name of ["coordinator", "merge-next.sh", "opencode-sessions.sh"]) {
      writeFileSync(join(copyBin, name), readFileSync(join(srcBin, name)))
    }
    chmodSync(join(copyBin, "coordinator"), 0o755)
    symlinkSync("advancement-checklist", join(copyBin, "advancement-checklist"))
    const devBefore = git(dir, "rev-parse", "dev")
    try {
      const result = spawnSync(join(copyBin, "coordinator"), ["merge-next"], {
        cwd: wt, encoding: "utf8", env: { ...env, COORDINATOR_CHECK_CMD: "true" },
      })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain("produced no verdict")
      expect(git(dir, "rev-parse", "dev")).toBe(devBefore)
      const state = JSON.parse(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8"))
      expect(state.leases["loop-adv-bin"].status).toBe("submitted")
    } finally {
      rmSync(copyBin, { recursive: true, force: true })
    }
  })
})

describe("test-process env scrub (packages/coordinator/bunfig.toml)", () => {
  test("ambient coordinator control switches are scrubbed before this suite captures its env", () => {
    // The helpers above build child env by spreading process.env, and this
    // suite drives real merge-next runs: an ambient COORDINATOR_TEST_FF_FAIL=1
    // (or SKIP_* / CHECK_CMD) in the shell that launched `bun test` would
    // silently change the inner coordinator's behavior. The package bunfig's
    // [test] preload runs the root scrub (test/preload-env-scrub.ts) before
    // any test file here captures env — the root suite's [test] entry never
    // reaches a bun run from this directory. Probe it behaviorally: a nested
    // `bun test` from the package dir, launched with the switches set, must
    // start with them already deleted. (Mutation-checked: with the bunfig
    // moved aside the probe is red.)
    const probeDir = mkdtempSync(join(tmpdir(), "adv-env-probe-"))
    scratchDirs.push(probeDir)
    const probe = join(probeDir, "probe-env.test.ts")
    writeFileSync(
      probe,
      [
        'import { expect, test } from "bun:test"',
        'test("ambient switches scrubbed at preload", () => {',
        "  expect(process.env.COORDINATOR_TEST_FF_FAIL).toBeUndefined()",
        "  expect(process.env.COORDINATOR_SKIP_DOCS_WATCH).toBeUndefined()",
        "  expect(process.env.COORDINATOR_CHECK_CMD).toBeUndefined()",
        "})",
        "",
      ].join("\n"),
    )
    const result = spawnSync("bun", ["test", probe], {
      cwd: join(import.meta.dir, ".."),
      encoding: "utf8",
      env: { ...process.env, COORDINATOR_TEST_FF_FAIL: "1", COORDINATOR_SKIP_DOCS_WATCH: "1", COORDINATOR_CHECK_CMD: "false" },
    })
    expect(result.status, result.stderr).toBe(0)
    expect(`${result.stdout}${result.stderr}`).toContain("1 pass")
  })
})

describe("advancement-checklist", () => {
  test("an advancing change is six yes", () => {
    const { dir, old, next } = fixture()
    const rec = run(dir, old, next, "my-lease", "yes")
    expect(rec.verdict).toBe("yes")
    expect(okMap(rec)).toEqual({
      changed: "yes", declared: "yes", tested: "yes", preserved: "yes", green: "yes", cleancode: "yes",
    })
  })

  test("cleancode is the last checklist item", () => {
    const { dir, old, next } = fixture()
    const rec = run(dir, old, next, "my-lease", "yes")
    expect(rec.checks.at(-1).id).toBe("cleancode")
    expect(rec.checks.at(-1).ok).toBe("yes")
  })

  test("a clean-code hygiene error on a touched source path turns the verdict no", () => {
    const { dir, old } = fixture()
    writeHygieneScript(dir, "#!/usr/bin/env bash\necho 'error: debug leftovers'\nexit 1\n")
    writeFileSync(join(dir, "docs", "changelog.html"), "<!-- behavior-change: my-lease — advances X. -->\n")
    writeFileSync(join(dir, "test", "new.test.ts"), "test('new', () => {})\n")
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "new")
    const rec = run(dir, old, git(dir, "rev-parse", "HEAD"), "my-lease", "yes")
    expect(rec.verdict).toBe("no")
    expect(okMap(rec).cleancode).toBe("no")
    expect(rec.checks.at(-1).fix).toContain("code-hygiene.sh")
  })

  test("a leading-dash source filename cannot turn hygiene into a successful no-op", () => {
    const { dir, old } = fixture(`#!/usr/bin/env bash
if [ "\${1:-}" = "--help" ]; then exit 0; fi
if [ "\${1:-}" = "--" ]; then shift; fi
for f in "$@"; do
  grep -q HYGIENE_FINDING -- "$f" && { echo "finding in $f"; exit 1; }
done
exit 0
`)
    writeFileSync(join(dir, "--help"), "#!/usr/bin/env bash\n# HYGIENE_FINDING\n")
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "leading-dash source")

    const rec = run(dir, old, git(dir, "rev-parse", "HEAD"), "my-lease", "yes")
    expect(rec.verdict).toBe("no")
    expect(okMap(rec).cleancode).toBe("no")
    expect(rec.checks.at(-1).fix).toContain("finding in --help")
  })

  test("a missing clean-code hygiene script cannot prove clean code", () => {
    const { dir, old } = fixture()
    rmSync(join(dir, ".agents", "skills", "clean-code-habits", "scripts", "code-hygiene.sh"))
    writeFileSync(join(dir, "docs", "changelog.html"), "<!-- behavior-change: my-lease — advances X. -->\n")
    writeFileSync(join(dir, "test", "new.test.ts"), "test('new', () => {})\n")
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "new")
    const rec = run(dir, old, git(dir, "rev-parse", "HEAD"), "my-lease", "yes")
    expect(rec.verdict).toBe("no")
    expect(okMap(rec).cleancode).toBe("no")
  })

  test("cleancode config rotates the gate to another skill and script", () => {
    const { dir, old } = fixture()
    // The default script passes; the configured one fails, so a no proves the configured path ran.
    writeHygieneScript(dir, "#!/usr/bin/env bash\nexit 0\n")
    writeSkillScript(dir, "house-style", "scripts/house-check.sh", "#!/usr/bin/env bash\necho 'house style error'\nexit 1\n")
    writeCleancodeConfig(dir, { cleancode: { skill: "house-style", hygieneScript: "scripts/house-check.sh" } })
    const next = commitAdvance(dir)
    const rec = run(dir, old, next, "my-lease", "yes")
    expect(okMap(rec).cleancode).toBe("no")
    expect(rec.checks.at(-1).fix).toContain(".agents/skills/house-style/scripts/house-check.sh")
    expect(rec.checks.at(-1).fix).toContain(".agents/skills/house-style/SKILL.md")
    expect(rec.checks.at(-1).fix).toContain("house style error")
  })

  test("GOAL_LOOP_HYGIENE_SCRIPT overrides the configured script for one run", () => {
    const { dir, old } = fixture()
    // The configured script is missing; the env override points at a passing one.
    writeCleancodeConfig(dir, { cleancode: { skill: "house-style", hygieneScript: "scripts/missing.sh" } })
    writeSkillScript(dir, "env-style", "scripts/env-check.sh", "#!/usr/bin/env bash\nexit 0\n")
    const next = commitAdvance(dir)
    const rec = run(dir, old, next, "my-lease", "yes", { GOAL_LOOP_HYGIENE_SCRIPT: ".agents/skills/env-style/scripts/env-check.sh" })
    expect(okMap(rec).cleancode).toBe("yes")
  })

  test("an absolute configured hygiene script is refused without executing it", () => {
    const { dir, old } = fixture()
    const outside = writeOutsideHygiene()
    writeCleancodeConfig(dir, { cleancode: { skill: "clean-code-habits", hygieneScript: outside.script } })
    const next = commitAdvance(dir)
    const rec = run(dir, old, next, "my-lease", "yes")
    expect(okMap(rec).cleancode).toBe("no")
    expect(existsSync(outside.marker)).toBe(false)
  })

  test("a hygiene skill with .. traversal is refused without executing its script", () => {
    const { dir, old } = fixture()
    const outside = writeOutsideHygiene()
    const skills = join(dir, ".agents", "skills")
    writeCleancodeConfig(dir, { cleancode: { skill: relative(skills, outside.dir), hygieneScript: "hygiene.sh" } })
    const next = commitAdvance(dir)
    const rec = run(dir, old, next, "my-lease", "yes")
    expect(okMap(rec).cleancode).toBe("no")
    expect(existsSync(outside.marker)).toBe(false)
  })

  test("a hygiene environment override with .. traversal is refused without executing it", () => {
    const { dir, old } = fixture()
    const outside = writeOutsideHygiene()
    writeSkillScript(dir, "env-style", "scripts/env-check.sh", "#!/usr/bin/env bash\nexit 0\n")
    const next = commitAdvance(dir)
    const rec = run(dir, old, next, "my-lease", "yes", {
      GOAL_LOOP_HYGIENE_SCRIPT: relative(dir, outside.script),
    })
    expect(okMap(rec).cleancode).toBe("no")
    expect(existsSync(outside.marker)).toBe(false)
  })

  test("a hygiene symlink that escapes the repository is refused without executing it", () => {
    const { dir, old } = fixture()
    const outside = writeOutsideHygiene()
    const inRepoScript = join(dir, ".agents", "skills", "clean-code-habits", "scripts", "code-hygiene.sh")
    unlinkSync(inRepoScript)
    symlinkSync(outside.script, inRepoScript)
    const next = commitAdvance(dir)
    const rec = run(dir, old, next, "my-lease", "yes")
    expect(okMap(rec).cleancode).toBe("no")
    expect(existsSync(outside.marker)).toBe(false)
  })

  test("a readable source symlink is refused without executing hygiene", () => {
    const outside = writeOutsideHygiene()
    const { dir, old } = fixture(`#!/usr/bin/env bash\nprintf executed > '${outside.marker}'\n`)
    mkdirSync(join(dir, "src"), { recursive: true })
    writeFileSync(join(outside.dir, "secret.ts"), "// HYGIENE_FINDING\n")
    symlinkSync(join(outside.dir, "secret.ts"), join(dir, "src", "leak"))
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "symlinked source")

    const rec = run(dir, old, git(dir, "rev-parse", "HEAD"), "my-lease", "yes")
    expect(okMap(rec).cleancode).toBe("no")
    expect(rec.checks.at(-1).detail).toContain("symbolic link")
    expect(rec.checks.at(-1).detail).toContain("src/leak")
    expect(rec.checks.at(-1).fix).not.toContain("HYGIENE_FINDING")
    expect(existsSync(outside.marker)).toBe(false)
  })

  test("an in-repository source symlink alias is refused", () => {
    const { dir, old } = fixture()
    mkdirSync(join(dir, "src"), { recursive: true })
    writeFileSync(join(dir, "src", "probe.ts"), "// clean\n")
    symlinkSync("probe.ts", join(dir, "src", "alias.ts"))
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "source alias")

    const rec = run(dir, old, git(dir, "rev-parse", "HEAD"), "my-lease", "yes")
    expect(okMap(rec).cleancode).toBe("no")
    expect(rec.checks.at(-1).detail).toContain("symbolic link")
    expect(rec.checks.at(-1).detail).toContain("src/alias.ts")
  })

  test("a rotated script that is missing is named in the cleancode detail", () => {
    const { dir, old } = fixture()
    writeCleancodeConfig(dir, { cleancode: { skill: "house-style", hygieneScript: "scripts/missing.sh" } })
    const next = commitAdvance(dir)
    const rec = run(dir, old, next, "my-lease", "yes")
    expect(okMap(rec).cleancode).toBe("no")
    expect(rec.checks.at(-1).detail).toContain(".agents/skills/house-style/scripts/missing.sh")
  })

  test("a change with no touched source path has nothing to check for cleancode", () => {
    const { dir, next } = fixture()
    writeFileSync(join(dir, "NOTES.md"), "docs only\n")
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "docs")
    const rec = run(dir, next, git(dir, "rev-parse", "HEAD"), "my-lease", "yes")
    expect(okMap(rec).cleancode).toBe("yes")
    expect(rec.checks.at(-1).detail).toBe("no source files changed")
  })

  test("an unchanged tree is not an advancement", () => {
    const { dir, old } = fixture()
    const rec = run(dir, old, old, "my-lease", "yes")
    expect(rec.verdict).toBe("no")
    expect(okMap(rec).changed).toBe("no")
    expect(okMap(rec).declared).toBe("no")
    expect(okMap(rec).tested).toBe("no")
  })

  test("a red check alone turns the verdict no", () => {
    const { dir, old, next } = fixture()
    const rec = run(dir, old, next, "my-lease", "no")
    expect(rec.verdict).toBe("no")
    expect(okMap(rec).green).toBe("no")
  })

  test("removing test cases or a gate script fails preserved even with new evidence", () => {
    // The old fixture declares two cases; the new file declares one, so the deletion cannot
    // be offset by the addition. The gate script deletion fails independently.
    const { dir, old } = fixture()
    unlinkSync(join(dir, "test", "existing.test.ts"))
    unlinkSync(join(dir, "script", "gate", "one.ts"))
    writeFileSync(join(dir, "docs", "changelog.html"), "<!-- behavior-change: my-lease — advances X. -->\n")
    writeFileSync(join(dir, "test", "new.test.ts"), "test('new', () => {})\n")
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "removal")
    const rec = run(dir, old, git(dir, "rev-parse", "HEAD"), "my-lease", "yes")
    expect(rec.verdict).toBe("no")
    expect(okMap(rec).preserved).toBe("no")
    expect(rec.checks.find((c: any) => c.id === "preserved").detail).toContain("test cases 2 -> 1")
  })

  test("removing only markdown under test/ and script/gate/ still preserves", () => {
    // Regression (audit-cuts): the old patterns counted ANY file under test/ or script/gate/,
    // so deleting test/README.md indexes forced verbatim restorations. Only source files count.
    const { dir, next } = fixture()
    unlinkSync(join(dir, "test", "README.md"))
    unlinkSync(join(dir, "script", "gate", "README.md"))
    writeFileSync(join(dir, "docs", "changelog.html"), "<!-- behavior-change: md-lease — advances X. -->\n")
    writeFileSync(join(dir, "test", "another.test.ts"), "test('another', () => {})\n")
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "markdown-removal")
    const rec = run(dir, next, git(dir, "rev-parse", "HEAD"), "md-lease", "yes")
    expect(rec.verdict).toBe("yes")
    expect(okMap(rec).preserved).toBe("yes")
  })

  test("a README-only change under test/ is not a tested change", () => {
    const { dir, next } = fixture()
    writeFileSync(join(dir, "test", "README.md"), "# tests, revised\n")
    writeFileSync(join(dir, "docs", "changelog.html"), "<!-- behavior-change: md-lease — advances X. -->\n")
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "readme-only")
    const rec = run(dir, next, git(dir, "rev-parse", "HEAD"), "md-lease", "yes")
    expect(rec.verdict).toBe("no")
    expect(okMap(rec).tested).toBe("no")
  })

  test("a changelog larger than the pipe buffer still finds the declaration (SIGPIPE regression)", () => {
    const { dir, old } = fixture()
    const pad = "x".repeat(120_000) // one line larger than a 64 KiB pipe buffer
    // Marker first, then the bulk: old `printf | grep -q` hits the marker, exits, and dies of
    // SIGPIPE on the remaining bytes under `pipefail` — a false "no". Pure-bash matching fixes it.
    writeFileSync(join(dir, "docs", "changelog.html"), `<!-- behavior-change: my-lease — advances X. -->\n${pad}\n`)
    writeFileSync(join(dir, "test", "big.test.ts"), "test('big', () => {})\n")
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "big")
    const rec = run(dir, old, git(dir, "rev-parse", "HEAD"), "my-lease", "yes")
    expect(okMap(rec).declared).toBe("yes")
    expect(rec.verdict).toBe("yes")
  })

  test("a looped touched source file cannot prove clean code", () => {
    const { dir, old } = fixture()
    writeFileSync(join(dir, "docs", "changelog.html"), "<!-- behavior-change: my-lease — advances X. -->\n")
    writeFileSync(join(dir, "test", "new.test.ts"), "test('new', () => {})\n")
    mkdirSync(join(dir, "src"), { recursive: true })
    // Self-symlink: `[ -f ]` reads it absent, so the looped source was excluded from
    // changed_source and cleancode stayed yes over no readable source at all.
    symlinkSync("loop.ts", join(dir, "src", "loop.ts"))
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "loop source")
    const rec = run(dir, old, git(dir, "rev-parse", "HEAD"), "my-lease", "yes")
    expect(rec.verdict).toBe("no")
    expect(okMap(rec).cleancode).toBe("no")
  })

  test("more than five arguments exits 2 with usage instead of ignoring the extra", () => {
    const { dir, old, next } = fixture()
    const r = spawnSync("bash", [helper, dir, old, next, "my-lease", "yes", "extra"], { encoding: "utf8" })
    expect(r.status).toBe(2)
    expect(r.stderr).toContain("usage: advancement-checklist")
  })

  test("a green value other than yes or no exits 2 with usage", () => {
    const { dir, old, next } = fixture()
    const r = spawnSync("bash", [helper, dir, old, next, "my-lease", "maybe"], { encoding: "utf8" })
    expect(r.status).toBe(2)
    expect(r.stderr).toContain("usage: advancement-checklist")
  })

  test("a missing green argument exits 2 with usage instead of defaulting to no", () => {
    const { dir, old, next } = fixture()
    const spawned = spawnSync("bash", [helper, dir, old, next, "my-lease"], { encoding: "utf8" })
    expect(spawned.status).toBe(2)
    expect(spawned.stderr).toContain("usage: advancement-checklist")
  })

  test("flag-like ref and slug arguments exit 2 with usage instead of an all-no verdict", () => {
    const { dir, old, next } = fixture()
    for (const args of [
      [dir, "--bogus", next, "my-lease", "yes"],
      [dir, old, "--bogus", "my-lease", "yes"],
      [dir, old, next, "--bogus", "yes"],
    ]) {
      const spawned = spawnSync("bash", [helper, ...args], { encoding: "utf8" })
      expect(spawned.status).toBe(2)
      expect(spawned.stderr).toContain("usage: advancement-checklist")
    }
  })

  test("a flag-like repo argument exits 2 with usage instead of an all-no verdict", () => {
    const { old, next } = fixture()
    const r = spawnSync("bash", [helper, "--help", old, next, "my-lease", "yes"], { encoding: "utf8" })
    expect(r.status).toBe(2)
    expect(r.stderr).toContain("usage: advancement-checklist")
  })

  test("an unreadable old ref cannot prove declared or preserved (unknown is not a green count)", () => {
    const { dir, next } = fixture()
    // A bogus old ref: every old-side git probe fails. Pre-fix the failed cat-file read as
    // "changelog absent at old" (declared=yes) and the failed ls-tree counts read as 0
    // (preserved=yes) — the gate passed its two old-side items on reads nobody made.
    const rec = run(dir, "bogus-old-ref-xyz", next, "my-lease", "yes")
    expect(rec.verdict).toBe("no")
    expect(okMap(rec).declared).toBe("no")
    expect(okMap(rec).preserved).toBe("no")
  })

  test("a failed declaration points at docs/changelog.html and the line to edit", () => {
    const { dir, old } = fixture()
    writeFileSync(join(dir, "docs", "changelog.html"), "<html><!-- changes:start --><!-- changes:end --></html>\n")
    writeFileSync(join(dir, "test", "nodecl.test.ts"), "test('nodecl', () => {})\n")
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "no-decl")
    const rec = run(dir, old, git(dir, "rev-parse", "HEAD"), "my-lease", "yes")
    const decl = rec.checks.find((c: any) => c.id === "declared")
    expect(decl.ok).toBe("no")
    expect(decl.fix).toContain("docs/changelog.html:")
    expect(decl.fix).toContain("behavior-change: my-lease")
  })
})

describe("coordinator bin entry contracts", () => {
  const binDir = join(import.meta.dir, "..", "bin")
  const coordinator = join(binDir, "coordinator")

  for (const flag of ["-h", "--help"]) {
    test(`advancement-checklist sole ${flag} exits 0 with usage on stdout`, () => {
      const r = spawnSync("bash", [helper, flag], { encoding: "utf8" })
      expect(r.status).toBe(0)
      expect(r.stdout).toContain("usage: advancement-checklist <repo> <old-ref> <new-ref> <slug> <green:yes|no>")
      expect(r.stderr).toBe("")
    })
  }

  test("advancement-checklist --help with an extra argument stays exit 2 with usage on stderr", () => {
    const r = spawnSync("bash", [helper, "--help", "extra"], { encoding: "utf8" })
    expect(r.status).toBe(2)
    expect(r.stderr).toContain("usage: advancement-checklist")
    expect(r.stdout).toBe("")
  })

  for (const name of ["merge-next.sh", "opencode-sessions.sh"]) {
    test(`${name} executed directly exits 2 with a sourced-by error and no stdout`, () => {
      const r = spawnSync("bash", [join(binDir, name)], { encoding: "utf8" })
      expect(r.status).toBe(2)
      expect(r.stderr).toContain(`${name} is sourced by`)
      expect(r.stdout).toBe("")
    })

    test(`${name} still sources cleanly`, () => {
      const r = spawnSync("bash", ["-c", 'source "$1"', "bash", join(binDir, name)], { encoding: "utf8" })
      expect(r.status).toBe(0)
      expect(r.stderr).toBe("")
    })
  }

  test("coordinator itself still runs (it sources both libraries)", () => {
    const r = spawnSync(coordinator, ["--help"], { encoding: "utf8" })
    expect(r.status).toBe(0)
    expect(r.stdout).toContain("usage: coordinator")
  })
})
