import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

export interface Fixture {
  readonly root: string
  readonly cleanup: () => void
}

const writeFiles = (root: string, files: Readonly<Record<string, string>>): void => {
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
}

/** A temp directory that is a committed git repo, for tests that need tracked files. */
export const makeRepo = (files: Readonly<Record<string, string>>): Fixture => {
  const root = mkdtempSync(join(tmpdir(), "repo-map-test-"))
  execFileSync("git", ["init", "-q"], { cwd: root })
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: root })
  execFileSync("git", ["config", "user.name", "Test"], { cwd: root })
  writeFiles(root, files)
  execFileSync("git", ["add", "-A"], { cwd: root })
  execFileSync("git", ["commit", "-qm", "init"], { cwd: root })
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

/** A temp directory with files but no git, for pure packer tests. */
export const makeDir = (files: Readonly<Record<string, string>>): Fixture => {
  const root = mkdtempSync(join(tmpdir(), "repo-map-test-"))
  writeFiles(root, files)
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}
