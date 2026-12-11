import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, parse, resolve } from "node:path"
import {
  PROTECTED_ROOT_OVERRIDE_ENV,
  protectedRootBlocked,
  protectedRootOverride,
  protectedRootReason,
} from "../../src/core/foundation/protected-root.ts"

const dirs: string[] = []

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-protected-root-"))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("protectedRootReason", () => {
  test("home itself is protected, a project folder below it is not", () => {
    const home = join(scratch(), "home", "user")
    mkdirSync(home, { recursive: true })
    const project = join(home, "my-project")
    mkdirSync(project)
    expect(protectedRootReason(home, home)).toBe("home directory")
    expect(protectedRootReason(project, home)).toBeUndefined()
  })

  test("the filesystem root is protected", () => {
    expect(protectedRootReason(parse(resolve("/")).root)).toBe("filesystem root")
  })

  test("ancestors of home are protected but a shared-prefix sibling is not", () => {
    const base = scratch()
    const home = join(base, "home", "user")
    mkdirSync(home, { recursive: true })
    expect(protectedRootReason(join(base, "home"), home)).toBe("ancestor of the home directory")
    expect(protectedRootReason(join(base, "home", "user-old"), home)).toBeUndefined()
  })

  test("a symlinked home still matches its real path", () => {
    const base = scratch()
    const home = join(base, "real-home")
    mkdirSync(home)
    const link = join(base, "link-home")
    symlinkSync(home, link)
    expect(protectedRootReason(home, link)).toBe("home directory")
  })
})

describe("protectedRootOverride / protectedRootBlocked", () => {
  test("the override is opt-in: only canonical true spellings (case-insensitive) disable the guard", () => {
    const home = join(scratch(), "home")
    mkdirSync(home)
    expect(protectedRootBlocked(home, home, {})).toBe("home directory")
    expect(protectedRootBlocked(home, home, { [PROTECTED_ROOT_OVERRIDE_ENV]: "0" })).toBe("home directory")
    expect(protectedRootBlocked(home, home, { [PROTECTED_ROOT_OVERRIDE_ENV]: "no" })).toBe("home directory")
    expect(protectedRootBlocked(home, home, { [PROTECTED_ROOT_OVERRIDE_ENV]: "off" })).toBe("home directory")
    expect(protectedRootBlocked(home, home, { [PROTECTED_ROOT_OVERRIDE_ENV]: "garbage" })).toBe("home directory")
    expect(protectedRootOverride({ [PROTECTED_ROOT_OVERRIDE_ENV]: " TRUE " })).toBe(true)
    expect(protectedRootOverride({ [PROTECTED_ROOT_OVERRIDE_ENV]: "yes" })).toBe(true)
    expect(protectedRootBlocked(home, home, { [PROTECTED_ROOT_OVERRIDE_ENV]: " ON " })).toBeUndefined()
    expect(protectedRootBlocked(home, home, { [PROTECTED_ROOT_OVERRIDE_ENV]: "1" })).toBeUndefined()
  })
})
