import { describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isIgnoredPath, loadIgnoreRules } from "../src/ignore.ts"
import { startWatcher } from "../src/watcher.ts"

const rules = loadIgnoreRules("/nonexistent-root-for-defaults")

describe("default ignore rules", () => {
  test("ignores .git, node_modules, target, build outputs, caches, noisy internals", () => {
    const root = "/repo"
    expect(isIgnoredPath("/repo/.git/HEAD", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/node_modules/x/index.js", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/target/debug/app", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/dist/out.js", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/build/x.o", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/.cache/blob", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/__pycache__/x.pyc", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/.turbo/cache", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/.DS_Store", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/node_modules/.bin/x", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/src/app.ts", root, rules)).toBe(false)
  })

  test("a watched root under a default-ignored name is still watched", () => {
    // The defaults describe the tree under the root, not the root's own ancestry: a project that
    // happens to live in ~/build, ~/cache or a worktree/ directory must not be ignored whole.
    for (const root of ["/repo/build/proj", "/repo/cache", "/repo/worktree/wt-x", "/home/u/vendor/app"]) {
      expect(isIgnoredPath(`${root}/src/app.ts`, root, rules)).toBe(false)
    }
    // Inside the watched tree the same names still mean what they always did.
    expect(isIgnoredPath("/repo/build/proj/build/out.js", "/repo/build/proj", rules)).toBe(true)
    expect(isIgnoredPath("/repo/build/proj/node_modules/x/index.js", "/repo/build/proj", rules)).toBe(true)
  })

  test("ignores lockfiles, maps, logs, generated files", () => {
    const root = "/repo"
    expect(isIgnoredPath("/repo/bun.lock", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/package-lock.json", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/src/x.min.js", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/src/x.js.map", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/src/x.generated.ts", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/src/x.gen.ts", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/generated/api.ts", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/src/x.log", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/src/app.ts", root, rules)).toBe(false)
  })

  test("ignores sensitive files entirely", () => {
    const root = "/repo"
    expect(isIgnoredPath("/repo/.env", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/.env.local", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/keys.pem", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/server.key", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/id_rsa", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/.npmrc", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/.netrc", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/secrets.yaml", root, rules)).toBe(true)
    expect(isIgnoredPath("/repo/credentials.json", root, rules)).toBe(true)
  })
})

describe("hand-built rules keep the legacy evaluation", () => {
  // IgnoreRules.custom is absent only on hand-built rules (callers that never went through
  // loadIgnoreRules). They keep the segments/globs/prefixes evaluation, so pin it rather than
  // letting the modern custom-entry branch silently change their meaning.
  const handBuilt = {
    segments: new Set(["skip-me"]),
    globs: [/\.tmp$/],
    prefixes: ["vendor/generated"],
  }

  test("segments match anywhere, globs match the basename, prefixes are root-relative", () => {
    const root = "/repo"
    expect(isIgnoredPath("/repo/skip-me/a.txt", root, handBuilt)).toBe(true)
    expect(isIgnoredPath("/repo/nested/skip-me/a.txt", root, handBuilt)).toBe(true)
    expect(isIgnoredPath("/repo/notes/x.tmp", root, handBuilt)).toBe(true)
    expect(isIgnoredPath("/repo/vendor/generated/a.ts", root, handBuilt)).toBe(true)
    // A prefix is a path boundary, not a string prefix.
    expect(isIgnoredPath("/repo/vendor/generatedx/a.ts", root, handBuilt)).toBe(false)
    expect(isIgnoredPath("/repo/src/app.ts", root, handBuilt)).toBe(false)
  })

  test("a prefix is matched relative to the watched root, not the absolute path", () => {
    // The same tree watched from a parent root must not match: the prefix describes the root's tree.
    expect(isIgnoredPath("/repo/vendor/generated/a.ts", "/repo/vendor", handBuilt)).toBe(false)
    expect(isIgnoredPath("/repo/vendor/generated/a.ts", "/repo", handBuilt)).toBe(true)
  })
})

describe(".local-contextignore", () => {
  test("custom segments, globs and prefixes are honored", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-ignore-"))
    try {
      writeFileSync(join(root, ".local-contextignore"), ["# comment", "notes", "*.draft.md", "/vendor2", "docs/generated"].join("\n"))
      const custom = loadIgnoreRules(root)
      expect(isIgnoredPath(join(root, "notes", "a.txt"), root, custom)).toBe(true)
      expect(isIgnoredPath(join(root, "x.draft.md"), root, custom)).toBe(true)
      expect(isIgnoredPath(join(root, "vendor2", "a"), root, custom)).toBe(true)
      expect(isIgnoredPath(join(root, "docs", "generated", "a"), root, custom)).toBe(true)
      expect(isIgnoredPath(join(root, "docs", "real.md"), root, custom)).toBe(false)
      // defaults still active alongside custom rules
      expect(isIgnoredPath(join(root, "node_modules", "a"), root, custom)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a trailing-slash directory name matches that segment anywhere", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-ignore-"))
    try {
      writeFileSync(join(root, ".local-contextignore"), "cache2/\n")
      const custom = loadIgnoreRules(root)
      expect(isIgnoredPath(join(root, "cache2", "a.txt"), root, custom)).toBe(true)
      expect(isIgnoredPath(join(root, "nested", "cache2", "a.txt"), root, custom)).toBe(true)
      expect(isIgnoredPath(join(root, "cache2b", "a.txt"), root, custom)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a root-anchored trailing-slash pattern matches only under the root", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-ignore-"))
    try {
      writeFileSync(join(root, ".local-contextignore"), "/rootonly/\n")
      const custom = loadIgnoreRules(root)
      expect(isIgnoredPath(join(root, "rootonly", "a.txt"), root, custom)).toBe(true)
      // A leading slash anchors the pattern: it must not match the same name deeper in the tree.
      expect(isIgnoredPath(join(root, "nested", "rootonly", "a.txt"), root, custom)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a multi-segment trailing-slash pattern matches its subtree", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-ignore-"))
    try {
      writeFileSync(join(root, ".local-contextignore"), "deep/dir/\n")
      const custom = loadIgnoreRules(root)
      expect(isIgnoredPath(join(root, "deep", "dir", "a.txt"), root, custom)).toBe(true)
      expect(isIgnoredPath(join(root, "deep", "dir2", "a.txt"), root, custom)).toBe(false)
      // Same prefix rule as the bare `deep/dir` form: root-relative, not anywhere in the tree.
      expect(isIgnoredPath(join(root, "nested", "deep", "dir", "a.txt"), root, custom)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a negated glob re-includes one file an earlier custom glob excluded", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-ignore-"))
    try {
      writeFileSync(join(root, ".local-contextignore"), ["*.draft.md", "!keep.draft.md"].join("\n"))
      const custom = loadIgnoreRules(root)
      expect(isIgnoredPath(join(root, "x.draft.md"), root, custom)).toBe(true)
      expect(isIgnoredPath(join(root, "keep.draft.md"), root, custom)).toBe(false)
      expect(isIgnoredPath(join(root, "src", "app.ts"), root, custom)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a negated prefix re-includes one file inside a custom-ignored directory", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-ignore-"))
    try {
      writeFileSync(join(root, ".local-contextignore"), ["notes", "!notes/keep.txt"].join("\n"))
      const custom = loadIgnoreRules(root)
      expect(isIgnoredPath(join(root, "notes", "other.txt"), root, custom)).toBe(true)
      expect(isIgnoredPath(join(root, "notes", "keep.txt"), root, custom)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("the last matching custom pattern wins, so a later pattern can re-ignore a negated file", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-ignore-"))
    try {
      writeFileSync(join(root, ".local-contextignore"), ["*.draft.md", "!keep.draft.md", "keep.draft.md"].join("\n"))
      const custom = loadIgnoreRules(root)
      expect(isIgnoredPath(join(root, "keep.draft.md"), root, custom)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("negation never un-ignores built-in defaults, sensitive files included", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-ignore-"))
    try {
      writeFileSync(
        join(root, ".local-contextignore"),
        ["!.env", "!keys.pem", "!*.log", "!node_modules", "!.git"].join("\n"),
      )
      const custom = loadIgnoreRules(root)
      expect(isIgnoredPath(join(root, ".env"), root, custom)).toBe(true)
      expect(isIgnoredPath(join(root, "keys.pem"), root, custom)).toBe(true)
      expect(isIgnoredPath(join(root, "src", "x.log"), root, custom)).toBe(true)
      expect(isIgnoredPath(join(root, "node_modules", "a.js"), root, custom)).toBe(true)
      expect(isIgnoredPath(join(root, ".git", "config"), root, custom)).toBe(true)
      expect(isIgnoredPath(join(root, "src", "app.ts"), root, custom)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a negation with no earlier custom match, and a bare `!`, change nothing", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-ignore-"))
    try {
      writeFileSync(join(root, ".local-contextignore"), ["!", "!keep.txt", "!/"].join("\n"))
      const custom = loadIgnoreRules(root)
      expect(isIgnoredPath(join(root, "keep.txt"), root, custom)).toBe(false)
      expect(isIgnoredPath(join(root, "src", "app.ts"), root, custom)).toBe(false)
      expect(isIgnoredPath(join(root, ".env"), root, custom)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a missing ignore file is the ordinary case and stays silent", () => {
    const errors: unknown[] = []
    loadIgnoreRules("/nonexistent-root-for-defaults", (error) => errors.push(error))
    expect(errors).toEqual([])
  })

  test("an ignore path under a regular file proves absence (ENOTDIR) and stays silent", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-ignore-"))
    try {
      const fileAsDir = join(root, "not-a-dir")
      writeFileSync(fileAsDir, "")
      const errors: unknown[] = []
      const loaded = loadIgnoreRules(fileAsDir, (error) => errors.push(error))
      expect(errors).toEqual([])
      expect(isIgnoredPath(join(fileAsDir, ".env"), fileAsDir, loaded)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("an unreadable ignore file reports through onError but defaults still apply", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-ignore-"))
    try {
      // A directory in the ignore file's place makes the read fail with EISDIR, not ENOENT.
      mkdirSync(join(root, ".local-contextignore"))
      const errors: unknown[] = []
      const unreadable = loadIgnoreRules(root, (error) => errors.push(error))
      expect(errors).toHaveLength(1)
      expect((errors[0] as { code?: unknown }).code).toBe("EISDIR")
      // Built-in defaults still protect sensitive paths.
      expect(isIgnoredPath(join(root, ".env"), root, unreadable)).toBe(true)
      expect(isIgnoredPath(join(root, "src", "app.ts"), root, unreadable)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a readable ignore file loads its rules without reporting", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-ignore-"))
    try {
      writeFileSync(join(root, ".local-contextignore"), "notes\n")
      const errors: unknown[] = []
      const custom = loadIgnoreRules(root, (error) => errors.push(error))
      expect(errors).toEqual([])
      expect(isIgnoredPath(join(root, "notes", "a.txt"), root, custom)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a throwing onError hook cannot break the ignore load", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-ignore-"))
    try {
      mkdirSync(join(root, ".local-contextignore"))
      const rules = loadIgnoreRules(root, () => {
        throw new Error("reporter exploded")
      })
      expect(isIgnoredPath(join(root, ".env"), root, rules)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("the watcher surfaces an unreadable ignore file through its onError", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-ignore-"))
    try {
      mkdirSync(join(root, ".local-contextignore"))
      const errors: unknown[] = []
      const handle = startWatcher([root], () => undefined, [], 50, (error) => errors.push(error))
      try {
        expect(errors).toHaveLength(1)
        expect((errors[0] as { code?: unknown }).code).toBe("EISDIR")
        expect(handle.roots).toHaveLength(1)
      } finally {
        handle.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
