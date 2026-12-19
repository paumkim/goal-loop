/**
 * The TUI artifact gate. `dist/tui.js` is shipped precompiled, and until this gate existed `bun run check`
 * rebuilt it without ever comparing the result to the committed copy — a stale artifact (committed TUI
 * behind `src/tui.tsx`) passed every check and shipped. These tests pin both directions: fresh passes,
 * stale and missing fail, and a failing check never repairs the file it is complaining about.
 */
import { afterAll, describe, expect, test } from "bun:test"
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
const root = join(import.meta.dir, "..", "..")
const run = (args: string[]) => {
  const result = Bun.spawnSync(["bun", "script/gate/build.ts", ...args], { cwd: root })
  return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
}
/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "goal-dist-"))
  scratchDirs.push(dir)
  return dir
}
describe("dist/tui.js freshness gate", () => {
  test("the committed artifact matches a fresh build", () => {
    const result = run(["--check"])
    expect(result.stderr).toBe("")
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("matches a fresh build")
  })
  test("a stale artifact fails the check and is left exactly as it was", () => {
    const file = join(scratch(), "tui.js")
    writeFileSync(file, "// stale artifact\n")
    const result = run(["--check", "--target", file])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("is stale")
    expect(result.stderr).toContain("bun run compile")
    expect(readFileSync(file, "utf8")).toBe("// stale artifact\n") // never repaired by the check
  })
  test("a missing artifact fails the check with the repair instruction", () => {
    const file = join(scratch(), "absent.js")
    const result = run(["--check", "--target", file])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("is missing")
    expect(result.stderr).toContain("bun run compile")
  })
})

describe("build argument validation", () => {
  test("a trailing --target with no value fails fast before building or creating temp dirs", () => {
    const result = run(["--check", "--target"])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("usage:")
    expect(result.stderr).toContain("--target requires a value")
    expect(result.stdout).not.toContain("matches a fresh build")
    const leftovers = readdirSync(join(root, "dist")).filter((name) => name.startsWith(".check-") || name.startsWith(".build-"))
    expect(leftovers).toEqual([])
  })

  test("an unknown argument fails fast with usage before building", () => {
    const result = run(["--bogus"])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("usage:")
    expect(result.stderr).toContain("--bogus")
    const leftovers = readdirSync(join(root, "dist")).filter((name) => name.startsWith(".check-") || name.startsWith(".build-"))
    expect(leftovers).toEqual([])
  })

  test("flag-like, empty, whitespace and duplicate values all fail fast without creating temp dirs", () => {
    const scratchDir = mkdtempSync(join(tmpdir(), "goal-dist-argv-"))
    try {
      const cases: string[][] = [
        ["--target", "--check"],
        ["--check", "--target"],
        ["--target", join(scratchDir, "first.js"), "--target", join(scratchDir, "second.js")],
        ["--check", "--check"],
        ["--target", ""],
        ["--target", "   "],
      ]
      for (const args of cases) {
        const result = run(args)
        expect(result.code, args.join(" ")).toBe(1)
        expect(result.stderr, args.join(" ")).toContain("usage:")
        expect(result.stdout, args.join(" ")).not.toContain("matches a fresh build")
      }
      const leftovers = readdirSync(join(root, "dist")).filter((name) => name.startsWith(".check-") || name.startsWith(".build-"))
      expect(leftovers).toEqual([])
    } finally {
      rmSync(scratchDir, { recursive: true, force: true })
    }
  })
})

describe("atomic TUI artifact publish (regression)", () => {
  test("compile builds off to the side and renames the artifact into place", () => {
    const src = readFileSync(join(root, "script", "gate", "build.ts"), "utf8")
    // A direct write to the committed path used to make dist/tui.js vanish mid-rebuild; the host's
    // plugin watcher read it at that moment and the TUI reported "Plugin failed: goal-loop".
    expect(src).not.toContain("Bun.write(artifact, normalized)")
    expect(src).toContain('mkdtempSync(path.join(root, "dist", ".build-"))')
    const publish = src.slice(src.indexOf("const publish"))
    expect(publish).toContain("renameSync(staged, target)")
    expect(publish.indexOf("Bun.write(staged, body)")).toBeLessThan(publish.indexOf("renameSync(staged, target)"))
  })

  test("a compile leaves the artifact byte-identical and no scratch files behind", () => {
    const before = readFileSync(join(root, "dist", "tui.js"), "utf8")
    const result = run([])
    expect(result.code).toBe(0)
    expect(readFileSync(join(root, "dist", "tui.js"), "utf8")).toBe(before)
    const leftovers = readdirSync(join(root, "dist")).filter((name) => name.startsWith(".build-") || name.endsWith(".tmp"))
    expect(leftovers).toEqual([])
  })
})

// Regression: a fresh build is byte-stable in a scratch checkout whose node_modules is a symlink.
// Bun resolves the symlink to node_modules' real path; when that real path sits outside the scratch
// root it emits module-path comments with ordinary directory names before `node_modules`
// (`// ../../../<dir>/.../node_modules/...`). Normalization must still reduce those to
// `// node_modules/...`, or a scratch/merge checkout reports the committed artifact stale by +304
// bytes (8 node_modules comments in this repo) even though nothing about the source changed.
describe("byte-stable build in a scratch checkout with symlinked node_modules", () => {
  test("check passes in a scratch root outside the repo with node_modules symlinked in", () => {
    const main = realpathSync(root)
    const scratch = mkdtempSync(join(tmpdir(), "goal-dist-scratch-"))
    const wt = join(scratch, "wt")
    try {
      // A bare scratch checkout: just the sources, the gate script, the committed artifact...
      cpSync(join(main, "src"), join(wt, "src"), { recursive: true })
      mkdirSync(join(wt, "script", "gate"), { recursive: true })
      copyFileSync(join(main, "script", "gate", "build.ts"), join(wt, "script", "gate", "build.ts"))
      mkdirSync(join(wt, "dist"), { recursive: true })
      copyFileSync(join(main, "dist", "tui.js"), join(wt, "dist", "tui.js"))
      // ...with node_modules provided as a symlink whose real target sits outside the scratch root.
      symlinkSync(realpathSync(join(main, "node_modules")), join(wt, "node_modules"))
      const result = Bun.spawnSync(["bun", join(wt, "script", "gate", "build.ts"), "--check"], { cwd: wt })
      expect(result.stderr.toString()).not.toContain("is stale")
      expect(result.exitCode, result.stderr.toString()).toBe(0)
      expect(result.stdout.toString()).toContain("matches a fresh build")
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
})

// The temp build dirs live under dist/, so a checkout with no dist/ at all used to die in mkdtempSync
// with a raw ENOENT before either mode could do its job — including the compile that the check's own
// "is missing" diagnostic prescribes as the repair. Check stays read-only (it must not leave a dist/
// behind); compile creates dist/ and publishes the artifact.
describe("build in a scratch checkout with no dist/ directory", () => {
  const scratchNoDist = () => {
    const main = realpathSync(root)
    const scratchDir = mkdtempSync(join(tmpdir(), "goal-dist-nodist-"))
    const wt = join(scratchDir, "wt")
    cpSync(join(main, "src"), join(wt, "src"), { recursive: true })
    mkdirSync(join(wt, "script", "gate"), { recursive: true })
    copyFileSync(join(main, "script", "gate", "build.ts"), join(wt, "script", "gate", "build.ts"))
    symlinkSync(realpathSync(join(main, "node_modules")), join(wt, "node_modules"))
    return { scratchDir, wt }
  }

  test("check reports the missing artifact instead of crashing, and leaves no dist/ behind", () => {
    const { scratchDir, wt } = scratchNoDist()
    try {
      const result = Bun.spawnSync(["bun", join(wt, "script", "gate", "build.ts"), "--check"], { cwd: wt })
      const stderr = result.stderr.toString()
      expect(result.exitCode).toBe(1)
      expect(stderr).toContain("is missing")
      expect(stderr).toContain("bun run compile")
      expect(stderr).not.toContain("ENOENT")
      expect(existsSync(join(wt, "dist"))).toBe(false)
    } finally {
      rmSync(scratchDir, { recursive: true, force: true })
    }
  })

  test("compile creates dist/ and publishes the artifact", () => {
    const { scratchDir, wt } = scratchNoDist()
    try {
      const result = Bun.spawnSync(["bun", join(wt, "script", "gate", "build.ts")], { cwd: wt })
      expect(result.exitCode, result.stderr.toString()).toBe(0)
      expect(existsSync(join(wt, "dist", "tui.js"))).toBe(true)
      expect(existsSync(join(wt, "dist", "tui.d.ts"))).toBe(true)
    } finally {
      rmSync(scratchDir, { recursive: true, force: true })
    }
  })
})
