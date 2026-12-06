import { describe, expect, test } from "bun:test"
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { startDaemon } from "../src/daemon.ts"
import { currentBranch, findRepoRoot, repoInfoFor } from "../src/repo.ts"

/**
 * Presence-unknown detection: `statSync` follows symlinks, so a looped (ELOOP) `.git`
 * reads as absent — `isDirectory` false, `readFileSync` undefined — and detection used
 * to climb past it into the parent repository, attributing the inner checkout to the
 * outer repo and its branch. Only ENOENT/ENOTDIR prove absence; unknown presence counts
 * as present (mirrors src/core/coordinator/git.ts).
 */
describe("local-context repo presence-unknown detection", () => {
  const fixture = (): string => {
    const root = mkdtempSync(join(tmpdir(), "lc-repo-presence-"))
    // Outer repo with a readable branch.
    mkdirSync(join(root, ".git"), { recursive: true })
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/outer-branch\n")
    // Inner checkout whose `.git` is a self-loop symlink.
    const inner = join(root, "inner")
    mkdirSync(join(inner, ".git"), { recursive: true })
    rmSync(join(inner, ".git"), { recursive: true, force: true })
    symlinkSync(".git", join(inner, ".git"))
    mkdirSync(join(inner, "sub"), { recursive: true })
    return root
  }

  test("a looped .git anchors at its own directory instead of climbing to the parent repo", () => {
    const root = fixture()
    try {
      const inner = join(root, "inner")
      expect(findRepoRoot(inner)).toBe(inner)
      expect(findRepoRoot(join(inner, "sub"))).toBe(inner)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a looped .git does not borrow the parent repo's branch", () => {
    const root = fixture()
    try {
      const inner = join(root, "inner")
      const detected = repoInfoFor(join(inner, "sub"))
      expect(detected.repo).toBe(inner)
      // HEAD cannot be read through the loop: branch unknown, never the outer branch.
      expect(detected.branch).toBeUndefined()
      expect(currentBranch(inner)).toBeUndefined()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("ordinary detection is unchanged: real .git dir, .git file pointer, and no repo", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-repo-normal-"))
    try {
      const plain = join(root, "plain")
      mkdirSync(join(plain, ".git"), { recursive: true })
      writeFileSync(join(plain, ".git", "HEAD"), "ref: refs/heads/main\n")
      mkdirSync(join(plain, "sub"), { recursive: true })
      writeFileSync(join(plain, "sub", "note.txt"), "x")
      expect(findRepoRoot(join(plain, "sub"))).toBe(plain)
      // A file path searches from its parent directory, as before.
      expect(repoInfoFor(join(plain, "sub", "note.txt"))).toEqual({ repo: plain, branch: "main" })

      // Worktree-style `.git` file pointing at a real git dir.
      const gitDir = join(root, "elsewhere-gitdir")
      mkdirSync(gitDir, { recursive: true })
      writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/wt-branch\n")
      const linked = join(root, "linked")
      mkdirSync(linked, { recursive: true })
      writeFileSync(join(linked, ".git"), `gitdir: ${gitDir}\n`)
      expect(findRepoRoot(linked)).toBe(linked)
      expect(currentBranch(linked)).toBe("wt-branch")

      const bare = join(root, "bare", "deep")
      mkdirSync(bare, { recursive: true })
      expect(findRepoRoot(bare)).toBeUndefined()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("searching from the looped .git itself never climbs to the parent repo", () => {
    const root = fixture()
    try {
      const inner = join(root, "inner")
      const looped = join(inner, ".git")
      // Presence through the loop is unknown, so the search anchors at the given path
      // itself instead of walking up into the outer repository.
      expect(findRepoRoot(looped)).toBe(looped)
      // repoInfoFor on that path searches from its parent directory, which anchors
      // at the inner checkout (its looped `.git` counts as present there).
      expect(repoInfoFor(looped).repo).toBe(inner)
      expect(basename(inner)).toBe("inner")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

/**
 * Stale-socket removal: a crashed daemon can leave the socket path as a looped or
 * dangling symlink. `statSync` follows it and throws, the catch swallowed it as
 * "nothing there", and the bind then failed on the surviving link. `lstatSync` sees
 * the link itself: a dead link at the socket path is removed (the link, never its
 * target) so the daemon can bind.
 */
describe("local-context daemon stale socket link removal", () => {
  const withDaemon = async (setupSocket: (socketPath: string) => void, verify?: () => void): Promise<void> => {
    const home = mkdtempSync(join(tmpdir(), "lc-stale-socket-"))
    const runDir = join(home, "run")
    mkdirSync(runDir, { recursive: true })
    const socketPath = join(runDir, "shell.sock")
    const dbPath = join(home, "context.db")
    try {
      setupSocket(socketPath)
      const daemon = await startDaemon({ dbPath, socketPath })
      try {
        verify?.()
      } finally {
        await daemon.stop()
      }
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }

  test("a looped stale socket symlink is removed and the daemon binds", async () => {
    await withDaemon((socketPath) => {
      symlinkSync(basename(socketPath), socketPath)
    })
  })

  test("a dangling stale socket symlink is removed without touching its target path's neighbours", async () => {
    await withDaemon((socketPath) => {
      symlinkSync(join(tmpdir(), "lc-stale-socket-missing-target"), socketPath)
      expect(lstatSync(socketPath).isSymbolicLink()).toBe(true)
    })
  })

  test("a symlink-to-file stale socket is unlinked as a link; the target file survives", async () => {
    const home = mkdtempSync(join(tmpdir(), "lc-stale-socket-target-"))
    const runDir = join(home, "run")
    mkdirSync(runDir, { recursive: true })
    const target = join(home, "precious.txt")
    writeFileSync(target, "keep me\n")
    const socketPath = join(runDir, "shell.sock")
    symlinkSync(target, socketPath)
    try {
      const daemon = await startDaemon({ dbPath: join(home, "context.db"), socketPath })
      try {
        expect(readFileSync(target, "utf8")).toBe("keep me\n")
      } finally {
        await daemon.stop()
      }
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
