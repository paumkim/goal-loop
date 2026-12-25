import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { opencodeVersionTooOld } from "../../bin/goal-loop.mjs"
import { opencodeProvider } from "../../packages/harness/src/providers/opencode.ts"
import { expectedSpecifier, formatFailures, pinDrift, rewritePins } from "../../script/gate/version-pins.ts"

const pinned = (version: string) => ({
  "README.md": `Install \`${expectedSpecifier(version)}\` and go.\n`,
  "docs/install.html": `<code>${expectedSpecifier(version)}</code>\n`,
  "bin/goal-loop.mjs": `const FALLBACK_VERSION = "${version}";\n`,
})

describe("release version pins", () => {
  test("matching pins across README, install docs and CLI fallback are green", () => {
    expect(pinDrift("1.2.0", pinned("1.2.0"))).toEqual([])
  })

  test("live release pins match package.json", () => {
    const root = join(import.meta.dir, "..", "..")
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }
    const files = {
      "README.md": readFileSync(join(root, "README.md"), "utf8"),
      "docs/install.html": readFileSync(join(root, "docs/install.html"), "utf8"),
      "bin/goal-loop.mjs": readFileSync(join(root, "bin/goal-loop.mjs"), "utf8"),
    }
    expect(pinDrift(pkg.version, files)).toEqual([])
  })

  test("one stale specifier is reported with its file and actual pin", () => {
    const files = pinned("1.3.0")
    files["README.md"] = files["README.md"]!.replace("v1.3.0", "v1.2.0")
    expect(pinDrift("1.3.0", files)).toEqual(["README.md: pins v1.2.0 expected v1.3.0"])
  })

  test("a stale CLI fallback is reported separately from the specifier", () => {
    const files = pinned("1.3.0")
    files["bin/goal-loop.mjs"] = 'const FALLBACK_VERSION = "1.2.0";\n'
    expect(pinDrift("1.3.0", files)).toEqual(["bin/goal-loop.mjs: FALLBACK_VERSION=1.2.0 expected 1.3.0"])
  })

  test("a missing declaration or missing file is a failure, never a silent pass", () => {
    const files = pinned("1.2.0")
    files["bin/goal-loop.mjs"] = "const something = 1;\n"
    const drift = pinDrift("1.2.0", files)
    expect(drift).toContain("bin/goal-loop.mjs: FALLBACK_VERSION declaration not found")
    const current = pinned("1.2.0")
    const withoutReadme = { "docs/install.html": current["docs/install.html"]!, "bin/goal-loop.mjs": current["bin/goal-loop.mjs"]! }
    expect(pinDrift("1.2.0", withoutReadme)).toContain("README.md: missing file")
  })

  test("a file with no release specifier at all fails instead of passing silently", () => {
    const files = pinned("1.2.0")
    files["README.md"] = "Install manually.\n"
    files["docs/install.html"] = "<p>Install manually.</p>\n"
    const drift = pinDrift("1.2.0", files)
    expect(drift).toContain("README.md: release specifier not found (expected v1.2.0)")
    expect(drift).toContain("docs/install.html: release specifier not found (expected v1.2.0)")
  })

  test("the CLI reports a missing pin file as drift, not a raw ENOENT stack", () => {
    const dir = mkdtempSync(join(tmpdir(), "version-pins-missing-"))
    try {
      mkdirSync(join(dir, "script/gate"), { recursive: true })
      mkdirSync(join(dir, "docs"), { recursive: true })
      mkdirSync(join(dir, "bin"), { recursive: true })
      writeFileSync(join(dir, "script/gate/version-pins.ts"), readFileSync(join(import.meta.dir, "../../script/gate/version-pins.ts"), "utf8"))
      writeFileSync(join(dir, "package.json"), '{"version":"1.2.0"}\n')
      // README.md deliberately absent; the other two pins are correct.
      writeFileSync(join(dir, "docs/install.html"), `<code>${expectedSpecifier("1.2.0")}</code>\n`)
      writeFileSync(join(dir, "bin/goal-loop.mjs"), 'const FALLBACK_VERSION = "1.2.0";\n')
      const script = join(dir, "script/gate/version-pins.ts")
      for (const args of [[], ["--write"]] as const) {
        const run = spawnSync("bun", [script, ...args], { cwd: dir, encoding: "utf8" })
        expect(run.status).toBe(1)
        expect(run.stderr).toContain("README.md: missing file")
        expect(run.stderr).not.toContain("ENOENT")
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("rewrite updates every pin and is a no-op when already current", () => {
    const files = pinned("1.2.0")
    expect(rewritePins("1.3.0", files)).toEqual({
      "README.md": files["README.md"]!.replace("v1.2.0", "v1.3.0"),
      "docs/install.html": files["docs/install.html"]!.replace("v1.2.0", "v1.3.0"),
      "bin/goal-loop.mjs": files["bin/goal-loop.mjs"]!.replace("1.2.0", "1.3.0"),
    })
    expect(rewritePins("1.2.0", pinned("1.2.0"))).toEqual({})
  })

  test("a major version rewrite updates every pin together", () => {
    const files = pinned("1.2.0")
    expect(rewritePins("2.0.0", files)).toEqual({
      "README.md": files["README.md"]!.replace("v1.2.0", "v2.0.0"),
      "docs/install.html": files["docs/install.html"]!.replace("v1.2.0", "v2.0.0"),
      "bin/goal-loop.mjs": files["bin/goal-loop.mjs"]!.replace("1.2.0", "2.0.0"),
    })
  })

  test("a minor version rewrite updates every pin together", () => {
    const files = pinned("2.0.1")
    expect(rewritePins("2.1.0", files)).toEqual({
      "README.md": files["README.md"]!.replace("v2.0.1", "v2.1.0"),
      "docs/install.html": files["docs/install.html"]!.replace("v2.0.1", "v2.1.0"),
      "bin/goal-loop.mjs": files["bin/goal-loop.mjs"]!.replace("2.0.1", "2.1.0"),
    })
    expect(pinDrift("2.1.0", pinned("2.1.0"))).toEqual([])
  })

  test("a patch version rewrite updates every pin together", () => {
    const files = pinned("2.0.0")
    expect(rewritePins("2.0.1", files)).toEqual({
      "README.md": files["README.md"]!.replace("v2.0.0", "v2.0.1"),
      "docs/install.html": files["docs/install.html"]!.replace("v2.0.0", "v2.0.1"),
      "bin/goal-loop.mjs": files["bin/goal-loop.mjs"]!.replace("2.0.0", "2.0.1"),
    })
    expect(pinDrift("2.0.1", pinned("2.0.1"))).toEqual([])
  })

  test("a 2.1.0 to 2.1.1 patch rewrite updates every pin together", () => {
    const files = pinned("2.1.0")
    expect(rewritePins("2.1.1", files)).toEqual({
      "README.md": files["README.md"]!.replace("v2.1.0", "v2.1.1"),
      "docs/install.html": files["docs/install.html"]!.replace("v2.1.0", "v2.1.1"),
      "bin/goal-loop.mjs": files["bin/goal-loop.mjs"]!.replace("2.1.0", "2.1.1"),
    })
    expect(pinDrift("2.1.1", pinned("2.1.1"))).toEqual([])
  })

  test("a 2.1.2 to 2.1.3 patch rewrite updates every pin together", () => {
    const files = pinned("2.1.2")
    expect(rewritePins("2.1.3", files)).toEqual({
      "README.md": files["README.md"]!.replace("v2.1.2", "v2.1.3"),
      "docs/install.html": files["docs/install.html"]!.replace("v2.1.2", "v2.1.3"),
      "bin/goal-loop.mjs": files["bin/goal-loop.mjs"]!.replace("2.1.2", "2.1.3"),
    })
    expect(pinDrift("2.1.3", pinned("2.1.3"))).toEqual([])
  })

  test("a 2.1.3 to 2.1.4 patch rewrite updates every pin together", () => {
    const files = pinned("2.1.3")
    expect(rewritePins("2.1.4", files)).toEqual({
      "README.md": files["README.md"]!.replace("v2.1.3", "v2.1.4"),
      "docs/install.html": files["docs/install.html"]!.replace("v2.1.3", "v2.1.4"),
      "bin/goal-loop.mjs": files["bin/goal-loop.mjs"]!.replace("2.1.3", "2.1.4"),
    })
    expect(pinDrift("2.1.4", pinned("2.1.4"))).toEqual([])
  })

  test("a 2.1.4 to 2.1.5 patch rewrite updates every pin together", () => {
    const files = pinned("2.1.4")
    expect(rewritePins("2.1.5", files)).toEqual({
      "README.md": files["README.md"]!.replace("v2.1.4", "v2.1.5"),
      "docs/install.html": files["docs/install.html"]!.replace("v2.1.4", "v2.1.5"),
      "bin/goal-loop.mjs": files["bin/goal-loop.mjs"]!.replace("2.1.4", "2.1.5"),
    })
    expect(pinDrift("2.1.5", pinned("2.1.5"))).toEqual([])
  })

  test("failure output tells the agent which automated command fixes it", () => {
    expect(formatFailures(["README.md: pins v1.2.0 expected v1.3.0"])).toContain("README.md")
  })

  test("live docs name the specifier by placeholder, never a stale concrete release", () => {
    const root = join(import.meta.dir, "..", "..")
    const spec = readFileSync(join(root, "SPEC.md"), "utf8")
    // The workstream archive keeps history verbatim; only the live preamble is a current claim.
    const firstBlock = spec.indexOf("<!-- workstream:")
    const preamble = firstBlock === -1 ? spec : spec.slice(0, firstBlock)
    expect(preamble.match(/goal-loop#v\d/g) ?? []).toEqual([])
    expect(preamble.match(/current as of v\d/g) ?? []).toEqual([])
    const cliHeader = readFileSync(join(root, "bin/goal-loop.mjs"), "utf8").split("\n").slice(0, 30).join("\n")
    expect(cliHeader.match(/goal-loop#v\d/g) ?? []).toEqual([])
  })

  test("the documented OpenCode floor agrees across package.json, the CLI guard and every live doc", () => {
    const root = join(import.meta.dir, "..", "..")
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { engines?: { opencode?: string } }
    const match = /^>=\s*(\d+)\.(\d+)\.(\d+)$/.exec((pkg.engines?.opencode ?? "").trim())
    expect(match).not.toBeNull()
    const major = Number(match![1])
    const minor = Number(match![2])
    const patch = Number(match![3])
    const floor = `${major}.${minor}.${patch}`
    expect(opencodeProvider.compatibility?.minimumVersion).toBe(floor)
    // The CLI's install warning enforces the same floor: at it the host is accepted, just below it is refused.
    expect(opencodeVersionTooOld(`opencode ${floor}`)).toBe(false)
    const below = patch > 0 ? `${major}.${minor}.${patch - 1}` : minor > 0 ? `${major}.${minor - 1}.99` : `${major - 1}.99.99`
    expect(opencodeVersionTooOld(`opencode ${below}`)).toBe(true)
    // Every live doc that states the floor states this one; a bump updates them together.
    for (const doc of ["README.md", "docs/install.html", "CONTRIBUTING.md"]) {
      expect(readFileSync(join(root, doc), "utf8")).toContain(floor)
    }
  })
})

// Release automation (`script/release/release.ts`): version bump math, slug/claim scope,
// pending notes, package.json rewrite, and argv shape errors before any coordinator call.
const releaseScript = join(import.meta.dir, "..", "..", "script/release/release.ts")
function runRelease(args: readonly string[]) {
  const done = spawnSync("bun", [releaseScript, ...args], { cwd: join(import.meta.dir, "..", ".."), encoding: "utf8", timeout: 30_000 })
  return { status: done.status, stdout: done.stdout ?? "", stderr: done.stderr ?? "" }
}
describe("release automation", () => {
  test("patch, minor and major bump the right component; an exact greater version passes", async () => {
    const { nextVersion } = await import("../../script/release/release.ts")
    expect(nextVersion("2.1.0", "patch")).toBe("2.1.1")
    expect(nextVersion("2.1.0", "minor")).toBe("2.2.0")
    expect(nextVersion("2.1.0", "major")).toBe("3.0.0")
    expect(nextVersion("2.1.0", "2.5.3")).toBe("2.5.3")
    expect(() => nextVersion("2.1.0", "2.1.0")).toThrow()
    expect(() => nextVersion("2.1.0", "2.0.9")).toThrow()
    expect(() => nextVersion("2.1.0", "banana")).toThrow()
  })
  test("slug, claim scope and pending notes match the release-<major>-<minor>-<patch> shape", async () => {
    const { claimPaths, pendingNotes, releaseSlug, withVersion } = await import("../../script/release/release.ts")
    expect(releaseSlug("2.1.1")).toBe("release-2-1-1")
    const paths = claimPaths("release-2-1-1").split(",")
    expect(paths).toContain("package.json")
    expect(paths).toContain("bin/goal-loop.mjs")
    expect(paths).toContain(".goal-loop/spec-pending/release-2-1-1.md")
    expect(paths).toContain(".goal-loop/changelog-pending/release-2-1-1.md")
    const notes = pendingNotes("2.1.1", "2.1.0", "release-2-1-1")
    expect(notes[".goal-loop/changelog-pending/release-2-1-1.md"]).toContain("behavior-change: release-2-1-1")
    expect(notes[".goal-loop/spec-pending/release-2-1-1.md"]).toContain("github:paumkim/goal-loop#v2.1.1")
    expect(notes[".goal-loop/spec-pending/release-2-1-1.md"]).toContain("since v2.1.0")
    const before = '{\n  "name": "goal-loop",\n  "version": "2.1.0",\n  "other": "x"\n}\n'
    expect(withVersion(before, "2.1.1")).toBe(before.replace('"2.1.0"', '"2.1.1"'))
    expect(() => withVersion('{"name": "x"}', "1.0.0")).toThrow()
  })
  test("withVersion rewrites only the top-level version field", async () => {
    const { withVersion } = await import("../../script/release/release.ts")
    const before = '{"name":"x","dependencies":{"foo":{"version":"1.2.3"}},"version":"2.1.0"}\n'
    expect(withVersion(before, "2.1.1")).toBe(before.replace('"version":"2.1.0"', '"version":"2.1.1"'))
    expect(() => withVersion('{"name":"x","dependencies":{"foo":{"version":"1.2.3"}}}', "2.1.1")).toThrow("package.json has no version field")
  })
  test("--help exits 0; unknown flags, missing values and extra positionals exit 2", () => {
    const help = runRelease(["--help"])
    expect(help.status).toBe(0)
    expect(help.stdout).toContain("bun run release")
    for (const args of [["--bogus"], ["patch", "--bogus"], ["--agent"], ["--agent", "--dry-run"], ["a", "b", "c"]]) {
      expect(runRelease(args).status, args.join(" ")).toBe(2)
    }
  })
})
