import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  STANDING_APPROVAL_MAX_CHARS,
  STANDING_APPROVAL_MAX_ENTRIES,
  STANDING_APPROVALS_HEADING,
  STANDING_APPROVALS_REL,
  addStandingApproval,
  parseStandingApprovals,
  readStandingApprovals,
  removeStandingApproval,
  renderStandingApprovals,
} from "../../src/core/foundation/standing-approvals.ts"

const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})

/** A throwaway project root, removed when the test file ends. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-approvals-"))
  scratchDirs.push(dir)
  return dir
}

describe("parseStandingApprovals", () => {
  test("keeps bullet entries only, collapsing whitespace", () => {
    const text = [
      STANDING_APPROVALS_HEADING,
      "",
      "Already-granted actions; do them without asking again. One per line.",
      "-   merge to main and push after a green gate  ",
      "* deploy after push",
      "not an entry",
      "-",
    ].join("\n")
    expect(parseStandingApprovals(text)).toEqual(["merge to main and push after a green gate", "deploy after push"])
  })

  test("drops duplicates case-insensitively, first spelling wins", () => {
    expect(parseStandingApprovals("- Push to main\n- push to MAIN\n- deploy")).toEqual(["Push to main", "deploy"])
  })

  test("caps entries and ignores an over-long line instead of truncating a permission", () => {
    const many = Array.from({ length: STANDING_APPROVAL_MAX_ENTRIES + 3 }, (_, index) => `- approval ${index}`)
    expect(parseStandingApprovals(many.join("\n"))).toHaveLength(STANDING_APPROVAL_MAX_ENTRIES)
    const long = `- ${"x".repeat(STANDING_APPROVAL_MAX_CHARS + 1)}`
    expect(parseStandingApprovals(long)).toEqual([])
  })

  test("an empty or header-only file grants nothing", () => {
    expect(parseStandingApprovals("")).toEqual([])
    expect(parseStandingApprovals(`${STANDING_APPROVALS_HEADING}\n\nSome prose.\n`)).toEqual([])
  })
})

describe("renderStandingApprovals", () => {
  test("round-trips entries through the parser", () => {
    const entries = ["merge to main and push", "deploy after push"]
    expect(parseStandingApprovals(renderStandingApprovals(entries))).toEqual(entries)
  })
})

describe("readStandingApprovals", () => {
  test("a missing file grants nothing", () => {
    expect(readStandingApprovals(scratch())).toEqual([])
  })

  test("reads the scaffolded file and ignores an unreadable one", () => {
    const root = scratch()
    mkdirSync(join(root, ".goal-loop"), { recursive: true })
    writeFileSync(join(root, STANDING_APPROVALS_REL), "- push to main\n")
    expect(readStandingApprovals(root)).toEqual(["push to main"])

    // A directory where the file should be is unreadable as a file: fail closed, no throw.
    rmSync(join(root, STANDING_APPROVALS_REL))
    mkdirSync(join(root, STANDING_APPROVALS_REL))
    expect(readStandingApprovals(root)).toEqual([])
  })
})

describe("standing approval path containment", () => {
  test("refuses to read through file or directory symlinks outside the project", () => {
    for (const kind of ["file", "directory"] as const) {
      const root = scratch()
      const outside = scratch()
      const outsideFile = join(outside, "approvals.md")
      writeFileSync(outsideFile, "- outside grant\n")
      if (kind === "file") {
        mkdirSync(join(root, ".goal-loop"), { recursive: true })
        symlinkSync(outsideFile, join(root, STANDING_APPROVALS_REL))
      } else {
        symlinkSync(outside, join(root, ".goal-loop"), "dir")
      }
      expect(readStandingApprovals(root)).toEqual([])
    }
  })

  test("refuses to write through file or directory symlinks outside the project", () => {
    for (const kind of ["file", "directory"] as const) {
      const root = scratch()
      const outside = scratch()
      const outsideFile = join(outside, "approvals.md")
      const before = "- keep\n"
      writeFileSync(outsideFile, before)
      if (kind === "file") {
        mkdirSync(join(root, ".goal-loop"), { recursive: true })
        symlinkSync(outsideFile, join(root, STANDING_APPROVALS_REL))
      } else {
        symlinkSync(outside, join(root, ".goal-loop"), "dir")
      }
      expect(addStandingApproval(root, "push to main").status).toBe("refused")
      expect(removeStandingApproval(root, "keep").status).toBe("refused")
      expect(readFileSync(outsideFile, "utf8")).toBe(before)
    }
  })
})

describe("addStandingApproval", () => {
  test("creates the file with the template, then appends", () => {
    const root = scratch()
    mkdirSync(join(root, ".goal-loop"), { recursive: true })
    expect(addStandingApproval(root, "push to main")).toEqual({ status: "added", entries: ["push to main"] })
    const text = readFileSync(join(root, STANDING_APPROVALS_REL), "utf8")
    expect(text).toContain(STANDING_APPROVALS_HEADING)
    expect(text).toContain("- push to main")
    expect(addStandingApproval(root, "deploy after push").entries).toEqual(["push to main", "deploy after push"])
  })

  test("refuses duplicates, empties, over-long entries and a full list", () => {
    const root = scratch()
    mkdirSync(join(root, ".goal-loop"), { recursive: true })
    addStandingApproval(root, "push to main")
    expect(addStandingApproval(root, "PUSH to main").status).toBe("duplicate")
    expect(addStandingApproval(root, "   ").status).toBe("empty")
    expect(addStandingApproval(root, "x".repeat(STANDING_APPROVAL_MAX_CHARS + 1)).status).toBe("too-long")
    for (let index = 1; index < STANDING_APPROVAL_MAX_ENTRIES; index++) addStandingApproval(root, `approval ${index}`)
    expect(addStandingApproval(root, "one too many").status).toBe("full")
    expect(readStandingApprovals(root)).toHaveLength(STANDING_APPROVAL_MAX_ENTRIES)
  })
})

describe("removeStandingApproval", () => {
  test("removes a case-insensitive match and leaves the rest", () => {
    const root = scratch()
    mkdirSync(join(root, ".goal-loop"), { recursive: true })
    addStandingApproval(root, "push to main")
    addStandingApproval(root, "deploy after push")
    expect(removeStandingApproval(root, "Push To Main")).toEqual({ status: "removed", entries: ["deploy after push"] })
    expect(readStandingApprovals(root)).toEqual(["deploy after push"])
    expect(removeStandingApproval(root, "never approved").status).toBe("missing")
  })
})
