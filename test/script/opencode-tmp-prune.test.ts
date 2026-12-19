import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { OPENCODE_TMP_PRUNE_MAX_AGE_MS, planOpencodeTmpPrune, runOpencodeTmpPrune } from "../../script/gate/opencode-tmp-prune.ts"

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

function opencodeRoot(dir: string): string {
  const root = join(dir, "opencode")
  mkdirSync(root)
  return root
}

function place(path: string, mtimeMs: number): string {
  writeFileSync(path, "x")
  const when = new Date(mtimeMs)
  utimesSync(path, when, when)
  return path
}

const noOpenFiles = (): ReadonlySet<string> => new Set()

describe("planOpencodeTmpPrune", () => {
  test("uses a strict 12-hour boundary and excludes fresh and open files regardless of name", () => {
    const dir = tempDir("opencode-tmp-plan-")
    try {
      const now = Date.now()
      const root = opencodeRoot(dir)
      const old = now - OPENCODE_TMP_PRUNE_MAX_AGE_MS - 1000
      const stale = place(join(root, "stale.txt"), old)
      const hidden = place(join(root, ".hidden"), old)
      place(join(root, "at-cutoff"), now - OPENCODE_TMP_PRUNE_MAX_AGE_MS)
      place(join(root, "fresh"), now - 1000)
      const open = place(join(root, "open"), old)

      const planned = planOpencodeTmpPrune(root, now, () => new Set([open]))
      expect(planned.sort()).toEqual([stale, hidden].sort())
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("never plans symlinks, directories, nested files, or files in another root", () => {
    const dir = tempDir("opencode-tmp-shapes-")
    try {
      const now = Date.now()
      const old = now - OPENCODE_TMP_PRUNE_MAX_AGE_MS - 1000
      const root = opencodeRoot(dir)
      const direct = place(join(root, "direct"), old)
      const outside = place(join(dir, "outside"), old)
      symlinkSync(outside, join(root, "link"))
      const directory = join(root, "directory")
      mkdirSync(directory)
      place(join(directory, "nested"), old)
      const otherRoot = join(dir, "other-root")
      mkdirSync(otherRoot)
      place(join(otherRoot, "other"), old)

      expect(planOpencodeTmpPrune(root, now, noOpenFiles)).toEqual([direct])
      expect(existsSync(outside)).toBe(true)
      expect(existsSync(join(directory, "nested"))).toBe(true)
      expect(existsSync(join(otherRoot, "other"))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  test("plans stale files in deterministic code-unit order", () => {
    const dir = tempDir("opencode-tmp-order-")
    try {
      const now = Date.now()
      const old = now - OPENCODE_TMP_PRUNE_MAX_AGE_MS - 1000
      const root = opencodeRoot(dir)
      const apple = place(join(root, "apple"), old)
      const zebra = place(join(root, "Zebra"), old)

      expect(planOpencodeTmpPrune(root, now, noOpenFiles)).toEqual([zebra, apple])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("runOpencodeTmpPrune", () => {
  test("dry-run reports pending without deleting; apply removes only the safe plan", () => {
    const dir = tempDir("opencode-tmp-run-")
    try {
      const now = Date.now()
      const old = now - OPENCODE_TMP_PRUNE_MAX_AGE_MS - 1000
      const root = opencodeRoot(dir)
      const stale = place(join(root, "stale"), old)
      const open = place(join(root, "open"), old)
      const fresh = place(join(root, "fresh"), now)
      const options = { root, nowMs: now, openFilePaths: () => new Set([open]) }

      const dry = runOpencodeTmpPrune({ ...options, apply: false })
      expect(dry).toEqual({ status: "pending", files: [stale] })
      expect(existsSync(stale)).toBe(true)

      const applied = runOpencodeTmpPrune({ ...options, apply: true })
      expect(applied).toEqual({ status: "fixed", files: [stale] })
      expect(existsSync(stale)).toBe(false)
      expect(existsSync(open)).toBe(true)
      expect(existsSync(fresh)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("re-checks open files before apply so a newly opened planned file survives", () => {
    const dir = tempDir("opencode-tmp-recheck-")
    try {
      const now = Date.now()
      const root = opencodeRoot(dir)
      const stale = place(join(root, "stale"), now - OPENCODE_TMP_PRUNE_MAX_AGE_MS - 1000)
      expect(runOpencodeTmpPrune({ root, nowMs: now, openFilePaths: noOpenFiles }).status).toBe("pending")
      let checks = 0
      const applied = runOpencodeTmpPrune({
        root,
        nowMs: now,
        apply: true,
        openFilePaths: () => {
          checks++
          return checks === 1 ? new Set() : new Set([stale])
        },
      })
      expect(applied.status).toBe("ok")
      expect(checks).toBe(2)
      expect(existsSync(stale)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("an unavailable open-file check skips apply and preserves the file", () => {
    const dir = tempDir("opencode-tmp-unavailable-")
    try {
      const now = Date.now()
      const root = opencodeRoot(dir)
      const stale = place(join(root, "stale"), now - OPENCODE_TMP_PRUNE_MAX_AGE_MS - 1000)
      const outcome = runOpencodeTmpPrune({
        root,
        nowMs: now,
        apply: true,
        openFilePaths: () => {
          throw new Error("lsof unavailable")
        },
      })
      expect(outcome.status).toBe("skipped")
      if (outcome.status === "skipped") expect(outcome.reason).toContain("open-file status unavailable")
      expect(existsSync(stale)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a missing or symlinked root is skipped without touching its target", () => {
    const dir = tempDir("opencode-tmp-root-")
    try {
      const now = Date.now()
      const missing = runOpencodeTmpPrune({ root: join(dir, "missing"), nowMs: now, openFilePaths: noOpenFiles })
      expect(missing.status).toBe("skipped")
      if (missing.status === "skipped") expect(missing.reason).toContain("missing")

      const actual = opencodeRoot(dir)
      const target = place(join(actual, "target"), now - OPENCODE_TMP_PRUNE_MAX_AGE_MS - 1000)
      const link = join(dir, "linked-root")
      symlinkSync(actual, link)
      const unsafe = runOpencodeTmpPrune({ root: link, nowMs: now, apply: true, openFilePaths: noOpenFiles })
      expect(unsafe.status).toBe("skipped")
      expect(existsSync(target)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
