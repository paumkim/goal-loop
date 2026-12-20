/**
 * Pins for script/gate/selfcleanup.ts. The ledger planner is checked byte-for-byte
 * (keep + archive reconstruct the original; the kept tail is exactly what the
 * tail-bounded reader sees), and the apply paths run only in temp directories —
 * never the live .goal-loop.
 */
import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseJsonStream } from "../../src/core/coordinator/advancement-ledger.ts"
import { OPENCODE_TMP_PRUNE_MAX_AGE_MS } from "../../script/gate/opencode-tmp-prune.ts"
import {
  LEDGER_TAIL_MAX_BYTES,
  LOOSE_OBJECTS_MAX,
  TMP_PRUNE_MAX_AGE_MS,
  alignedTailStart,
  compactLedger,
  hygieneScriptOf,
  needsObjectPacking,
  parseObjectCounts,
  parseSelfcleanupArgs,
  planLedgerCompaction,
  planRuntimePrune,
  planTailTrim,
  planTmpPrune,
  runSelfcleanup,
} from "../../script/gate/selfcleanup.ts"

const record = (index: number): string =>
  `${JSON.stringify({ slug: `lease-${index}`, verdict: index % 3 === 0 ? "no" : "yes", checks: [{ id: "gate", ok: index % 3 === 0 ? "no" : "yes" }] }, null, 2)}\n`

/** A ledger comfortably past the tail window: ~3000 pretty records (~270 KiB). */
const largeLedger = (count = 3000): string => Array.from({ length: count }, (_, index) => record(index)).join("")

const slugsOf = (text: string): string[] =>
  parseJsonStream(text)
    .map((value) => (value as { slug?: unknown }).slug)
    .filter((slug): slug is string => typeof slug === "string")

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

describe("planLedgerCompaction", () => {
  test("a ledger within the tail window needs no compaction", () => {
    expect(planLedgerCompaction(record(1).repeat(10))).toBeUndefined()
  })

  test("keep + archive reconstruct the original byte-for-byte, keep starts at a record boundary", () => {
    const text = largeLedger()
    expect(Buffer.byteLength(text)).toBeGreaterThan(LEDGER_TAIL_MAX_BYTES)
    const plan = planLedgerCompaction(text)
    expect(plan).toBeDefined()
    expect(plan!.archive + plan!.keep).toBe(text)
    expect(plan!.keep.startsWith("{\n")).toBe(true)
    expect(plan!.archive.endsWith("}\n")).toBe(true)
    expect(alignedTailStart(text, LEDGER_TAIL_MAX_BYTES)).toBe(plan!.archive.length)
  })

  test("the kept tail carries the newest verdicts, exactly what the bounded reader sees", () => {
    const text = largeLedger()
    const plan = planLedgerCompaction(text)!
    const keptSlugs = slugsOf(plan.keep)
    const allSlugs = slugsOf(text)
    expect(keptSlugs.length).toBeGreaterThan(0)
    expect(keptSlugs.at(-1)).toBe(allSlugs.at(-1))
    expect(keptSlugs[0]).not.toBe(allSlugs[0])
    // The window minus at most one partial first line (one pretty-printed record line here).
    expect(Buffer.byteLength(plan.keep)).toBeLessThanOrEqual(LEDGER_TAIL_MAX_BYTES)
    expect(Buffer.byteLength(plan.keep)).toBeGreaterThan(LEDGER_TAIL_MAX_BYTES - 1024)
    // The archive's slugs are exactly the prefix the reader never reaches.
    expect(slugsOf(plan.archive)).toEqual(allSlugs.slice(0, allSlugs.length - keptSlugs.length))
  })

  test("a malformed span in the prefix archives verbatim; records around it still split at boundaries", () => {
    const head = Array.from({ length: 100 }, (_, index) => record(index)).join("")
    const tail = Array.from({ length: 3000 }, (_, index) => record(index + 100)).join("")
    const text = `${head}{ not json\n${tail}`
    const plan = planLedgerCompaction(text)!
    expect(plan.archive).toContain("{ not json\n")
    expect(plan.archive + plan.keep).toBe(text)
    expect(slugsOf(plan.keep).at(-1)).toBe("lease-3099")
  })

  test("one record larger than the window has no boundary to align to: no compaction", () => {
    const huge = `${JSON.stringify({ slug: "huge", verdict: "yes", detail: "x".repeat(LEDGER_TAIL_MAX_BYTES + 1024), checks: [{ id: "gate", ok: "yes" }] }, null, 2)}\n`
    expect(Buffer.byteLength(huge)).toBeGreaterThan(LEDGER_TAIL_MAX_BYTES)
    expect(planLedgerCompaction(huge)).toBeUndefined()
  })
})

describe("planTailTrim", () => {
  test("trims to the aligned tail and leaves small text alone", () => {
    const text = largeLedger()
    const trimmed = planTailTrim(text, 64 * 1024)!
    expect(trimmed.startsWith("{\n")).toBe(true)
    expect(text.endsWith(trimmed)).toBe(true)
    expect(planTailTrim(record(1), 64 * 1024)).toBeUndefined()
  })

  test("keeps a complete compact record at an exact tail boundary", () => {
    const entries = [0, 1, 2].map((index) => JSON.stringify({
      slug: `lease-${index}`,
      verdict: index === 1 ? "no" : "yes",
      checks: [{ id: "gate", ok: index === 1 ? "no" : "yes" }],
    }))
    const text = `${entries.join("\n")}\n`
    const firstPrefix = `${entries[0]!}\n`
    const maxBytes = Buffer.byteLength(text) - Buffer.byteLength(firstPrefix)
    expect(alignedTailStart(text, maxBytes)).toBe(firstPrefix.length)
    expect(planTailTrim(text, maxBytes)).toBe(`${entries[1]!}\n${entries[2]!}\n`)
  })
})

describe("compactLedger", () => {
  test("dry run reports pending and writes nothing; apply keeps the tail, archives the prefix, then is bounded", () => {
    const dir = tempDir("selfcleanup-ledger-")
    try {
      const ledger = join(dir, "advancement.jsonl")
      const archive = join(dir, "advancement.archive.jsonl")
      const text = largeLedger()
      writeFileSync(ledger, text)
      const plan = planLedgerCompaction(text)!

      const dry = compactLedger(ledger, archive, false)
      expect(dry.status).toBe("pending")
      expect(readFileSync(ledger, "utf8")).toBe(text)

      const applied = compactLedger(ledger, archive, true)
      expect(applied.status).toBe("fixed")
      if (applied.status === "fixed") {
        expect(applied.keptBytes).toBe(Buffer.byteLength(plan.keep))
        expect(applied.archivedBytes).toBe(Buffer.byteLength(plan.archive))
      }
      expect(readFileSync(ledger, "utf8")).toBe(plan.keep)
      expect(readFileSync(archive, "utf8")).toBe(plan.archive)

      const again = compactLedger(ledger, archive, true)
      expect(again).toEqual({ status: "skipped", reason: "ledger already bounded" })
      expect(readFileSync(archive, "utf8")).toBe(plan.archive)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a missing ledger skips instead of failing", () => {
    const dir = tempDir("selfcleanup-missing-")
    try {
      const outcome = compactLedger(join(dir, "advancement.jsonl"), join(dir, "advancement.archive.jsonl"), true)
      expect(outcome).toEqual({ status: "skipped", reason: "no advancement ledger" })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("planRuntimePrune", () => {
  test("only files past 30 days: old diagnostics and handoff notes, never fresh files, dirs, or other names", () => {
    const dir = tempDir("selfcleanup-runtime-")
    try {
      const runtimeRoot = join(dir, ".goal-loop")
      const diagnostics = join(runtimeRoot, "diagnostics")
      mkdirSync(diagnostics, { recursive: true })
      const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000)
      const fresh = new Date()
      const place = (path: string, when: Date): string => {
        writeFileSync(path, "x")
        utimesSync(path, when, when)
        return path
      }
      const oldDiag = place(join(diagnostics, "old.json"), old)
      place(join(diagnostics, "new.json"), fresh)
      const oldHandoff = place(join(runtimeRoot, "handoff-ses_old.md"), old)
      place(join(runtimeRoot, "handoff-ses_new.md"), fresh)
      place(join(runtimeRoot, "notes.md"), old)
      mkdirSync(join(diagnostics, "nested"))
      utimesSync(join(diagnostics, "nested"), old, old)

      const planned = planRuntimePrune(runtimeRoot, Date.now())
      expect(planned.sort()).toEqual([oldDiag, oldHandoff].sort())
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("planTmpPrune", () => {
  test("only stale dirs from this repo's mkdtemp families: never fresh dirs, other projects' dirs, wrong suffix shapes, files, or symlinks", () => {
    const dir = tempDir("selfcleanup-tmp-")
    try {
      const now = Date.now()
      const old = new Date(now - TMP_PRUNE_MAX_AGE_MS - 1000)
      const fresh = new Date(now)
      const staleDir = (name: string, when: Date): string => {
        const path = join(dir, name)
        mkdirSync(path)
        writeFileSync(join(path, "marker.txt"), "x")
        utimesSync(path, when, when)
        return path
      }
      const planned: string[] = []
      planned.push(staleDir("goal-git-AbC123", old))
      planned.push(staleDir("loop-e-AbC123", old))
      planned.push(staleDir("adv-check-AbC123", old))
      planned.push(staleDir("coordinator-races-AbC123", old))
      planned.push(staleDir("goalv2-sha-repo-AbC123", old))
      staleDir("goal-bootstrap-AbC123", fresh)
      staleDir("other-AbC123", old)
      staleDir("goal-git-AbC12", old)
      staleDir("goal-abcdef", old)
      const target = staleDir("target-dir", old)
      symlinkSync(target, join(dir, "goal-link-AbC123"))
      const file = join(dir, "goal-file-AbC123")
      writeFileSync(file, "x")
      utimesSync(file, old, old)

      expect(planTmpPrune(dir, now).sort()).toEqual(planned.sort())
      expect(existsSync(target)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a missing temp root plans nothing instead of failing", () => {
    const dir = tempDir("selfcleanup-tmp-")
    try {
      expect(planTmpPrune(join(dir, "gone"), Date.now())).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("runSelfcleanup tmp step", () => {
  test("dry run reports stale scratch dirs without removing them; apply removes them", () => {
    const dir = tempDir("selfcleanup-tmp-run-")
    try {
      const tmpRoot = join(dir, "tmp")
      mkdirSync(tmpRoot)
      const stale = join(tmpRoot, "goal-git-AbC123")
      mkdirSync(stale)
      const old = new Date(Date.now() - TMP_PRUNE_MAX_AGE_MS - 1000)
      utimesSync(stale, old, old)

      const dry = runSelfcleanup({ root: dir, mainRoot: dir, apply: false, only: ["tmp"], tmpRoot })
      expect(dry.failed).toBe(false)
      expect(dry.lines).toEqual([expect.stringContaining("tmp: pending")])
      expect(existsSync(stale)).toBe(true)

      const applied = runSelfcleanup({ root: dir, mainRoot: dir, apply: true, only: ["tmp"], tmpRoot })
      expect(applied.failed).toBe(false)
      expect(applied.lines).toEqual([expect.stringContaining("tmp: fixed")])
      expect(existsSync(stale)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("runSelfcleanup opencode-tmp step", () => {
  test("dry run reports the safe direct-file plan; apply preserves open and fresh files", () => {
    const dir = tempDir("selfcleanup-opencode-tmp-run-")
    try {
      const now = Date.now()
      const opencodeRoot = join(dir, "opencode")
      mkdirSync(opencodeRoot)
      const old = new Date(now - OPENCODE_TMP_PRUNE_MAX_AGE_MS - 1000)
      const stale = join(opencodeRoot, "stale")
      const open = join(opencodeRoot, "open")
      const fresh = join(opencodeRoot, "fresh")
      for (const path of [stale, open]) {
        writeFileSync(path, "x")
        utimesSync(path, old, old)
      }
      writeFileSync(fresh, "x")
      const options = {
        root: dir,
        mainRoot: dir,
        only: ["opencode-tmp"] as const,
        opencodeTmpRoot: opencodeRoot,
        opencodeTmpOpenFilePaths: () => new Set([open]),
        nowMs: now,
      }

      const dry = runSelfcleanup({ ...options, apply: false })
      expect(dry.failed).toBe(false)
      expect(dry.lines).toEqual([expect.stringContaining("opencode-tmp: pending")])
      expect(existsSync(stale)).toBe(true)

      const applied = runSelfcleanup({ ...options, apply: true })
      expect(applied.failed).toBe(false)
      expect(applied.lines).toEqual([expect.stringContaining("opencode-tmp: fixed")])
      expect(existsSync(stale)).toBe(false)
      expect(existsSync(open)).toBe(true)
      expect(existsSync(fresh)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("runSelfcleanup feedback step", () => {
  const entry = (text: string, extra: Record<string, string> = {}): string =>
    `${JSON.stringify({ at: "2026-12-13T00:00:00.000Z", text, version: "1.2.0", project: "/home/someone/other-project", ...extra })}\n`

  test("dry run reports the inbox without moving it; apply files every entry into the backlog and deletes the consumed file", () => {
    const dir = tempDir("selfcleanup-feedback-run-")
    try {
      const inbox = join(dir, "feedback.jsonl")
      writeFileSync(inbox, entry("merge-next hangs on dirty main", { command: "coordinator merge-next --wait" }) + entry("the help text lies about --dry-run"))

      const dry = runSelfcleanup({ root: dir, mainRoot: dir, apply: false, only: ["feedback"], feedbackInbox: inbox })
      expect(dry.failed).toBe(false)
      expect(dry.lines).toEqual([expect.stringContaining("feedback: pending — 2 entries")])
      expect(existsSync(inbox)).toBe(true)
      expect(existsSync(join(dir, "docs", "improvement-backlog.json"))).toBe(false)

      const applied = runSelfcleanup({ root: dir, mainRoot: dir, apply: true, only: ["feedback"], feedbackInbox: inbox })
      expect(applied.failed).toBe(false)
      expect(applied.lines).toEqual([expect.stringContaining("feedback: fixed — filed 2 entries")])
      expect(existsSync(inbox)).toBe(false)
      expect(existsSync(`${inbox}.consumed`)).toBe(false)
      const ledger = JSON.parse(readFileSync(join(dir, "docs", "improvement-backlog.json"), "utf8")) as {
        items: Array<Record<string, unknown>>
      }
      expect(ledger.items.map((item) => item.id)[0]).toMatch(/^feedback-merge-next-hangs-on-dirty-main-[0-9a-f]{12}$/)
      expect(ledger.items.map((item) => item.id)[1]).toMatch(/^feedback-the-help-text-lies-about-dry-run-[0-9a-f]{12}$/)
      expect(ledger.items[0]).toMatchObject({
        source: "agent",
        reporter: "other-project",
        category: "feedback",
        status: "open",
        improvement: "Reproduce with: coordinator merge-next --wait",
      })
      expect(ledger.items[0]!.context).toContain("from /home/someone/other-project")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a malformed line is parked, never filed, and never blocks the valid entries", () => {
    const dir = tempDir("selfcleanup-feedback-bad-")
    try {
      const inbox = join(dir, "feedback.jsonl")
      writeFileSync(inbox, `${entry("valid report")}not json\n${JSON.stringify({ at: "x" })}\n`)

      const applied = runSelfcleanup({ root: dir, mainRoot: dir, apply: true, only: ["feedback"], feedbackInbox: inbox })
      expect(applied.failed).toBe(false)
      expect(existsSync(inbox)).toBe(false)
      expect(readFileSync(`${inbox}.skipped`, "utf8")).toContain("line 2: invalid JSON")
      const ledger = JSON.parse(readFileSync(join(dir, "docs", "improvement-backlog.json"), "utf8")) as { items: Array<{ id: string }> }
      expect(ledger.items).toHaveLength(1)
      expect(ledger.items[0]!.id).toMatch(/^feedback-valid-report-[0-9a-f]{12}$/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("the same report from two projects upserts one item instead of duplicating it", () => {
    const dir = tempDir("selfcleanup-feedback-dedupe-")
    try {
      const inbox = join(dir, "feedback.jsonl")
      writeFileSync(inbox, entry("same friction", { project: "/one" }) + entry("same friction", { project: "/two" }))
      const applied = runSelfcleanup({ root: dir, mainRoot: dir, apply: true, only: ["feedback"], feedbackInbox: inbox })
      expect(applied.failed).toBe(false)
      const ledger = JSON.parse(readFileSync(join(dir, "docs", "improvement-backlog.json"), "utf8")) as { items: Array<{ id: string; reporter: string }> }
      expect(ledger.items).toHaveLength(1)
      expect(ledger.items[0]!.reporter).toBe("two")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("reports sharing a slug stem stay distinct items: a long shared prefix or non-ASCII text", () => {
    const dir = tempDir("selfcleanup-feedback-collide-")
    try {
      const inbox = join(dir, "feedback.jsonl")
      // Longer than the 60-character id stem, so both reports slug to the same prefix.
      const shared = "the merge-next command hangs forever when the main checkout is dirty and a "
      expect(shared.length).toBeGreaterThan(60)
      writeFileSync(
        inbox,
        entry(`${shared}peer agent holds the lock`) +
          entry(`${shared}stale lease never expires`) +
          entry("日本語のエラーが分かりません") +
          entry("別の日本語のエラーです"),
      )
      const applied = runSelfcleanup({ root: dir, mainRoot: dir, apply: true, only: ["feedback"], feedbackInbox: inbox })
      expect(applied.failed).toBe(false)
      const ledger = JSON.parse(readFileSync(join(dir, "docs", "improvement-backlog.json"), "utf8")) as { items: Array<{ id: string }> }
      expect(ledger.items).toHaveLength(4)
      expect(new Set(ledger.items.map((item) => item.id)).size).toBe(4)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a consumed file left by a crashed drain is filed first, never overwritten by the next inbox", () => {
    const dir = tempDir("selfcleanup-feedback-leftover-")
    try {
      const inbox = join(dir, "feedback.jsonl")
      writeFileSync(`${inbox}.consumed`, entry("earlier crash report"))
      writeFileSync(inbox, entry("new report"))
      const applied = runSelfcleanup({ root: dir, mainRoot: dir, apply: true, only: ["feedback"], feedbackInbox: inbox })
      expect(applied.failed).toBe(false)
      expect(existsSync(inbox)).toBe(false)
      expect(existsSync(`${inbox}.consumed`)).toBe(false)
      const ledger = JSON.parse(readFileSync(join(dir, "docs", "improvement-backlog.json"), "utf8")) as { items: Array<{ finding: string }> }
      expect(ledger.items.map((item) => item.finding)).toEqual(["earlier crash report", "new report"])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("test scratch cleanup regression pin", () => {
  test("no test file registers an exit handler for cleanup (it never fires under bun test; tracked afterAll cleanup instead)", () => {
    const repoRoot = join(import.meta.dir, "..", "..")
    const roots = ["test", "packages/loop/test", "packages/coordinator/test", "packages/local-context/test", "packages/repo-map/test"]
    // Built by concatenation so this file does not itself contain the needle.
    const needle = 'process.on("ex' + 'it",'
    const offenders: string[] = []
    const walk = (path: string): void => {
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        const child = join(path, entry.name)
        if (entry.isDirectory()) {
          if (entry.name !== "node_modules") walk(child)
        } else if (entry.name.endsWith(".ts") && readFileSync(child, "utf8").includes(needle)) {
          offenders.push(child.slice(repoRoot.length + 1))
        }
      }
    }
    for (const root of roots) {
      const path = join(repoRoot, root)
      if (existsSync(path)) walk(path)
    }
    expect(offenders).toEqual([])
  })
})

describe("parseSelfcleanupArgs", () => {
  test("defaults to a dry run over every step; --apply and --only narrow it", () => {
    expect(parseSelfcleanupArgs([]).apply).toBe(false)
    expect(parseSelfcleanupArgs([]).only.length).toBe(10)
    expect(parseSelfcleanupArgs([]).only).toContain("opencode-tmp")
    expect(parseSelfcleanupArgs(["--apply", "--only", "ledger,backlog"])).toEqual({ apply: true, only: ["ledger", "backlog"] })
  })

  test("unknown steps and stray arguments throw", () => {
    expect(() => parseSelfcleanupArgs(["--only", "bogus"])).toThrow("unknown step")
    expect(() => parseSelfcleanupArgs(["--apply", "extra"])).toThrow("unknown argument")
    expect(() => parseSelfcleanupArgs(["--only"])).toThrow()
  })

  test("a duplicate --only throws instead of silently last-winning", () => {
    expect(() => parseSelfcleanupArgs(["--only", "ledger", "--only", "tmp"])).toThrow("duplicate --only")
  })
})

describe("hygieneScriptOf", () => {
  const withConfig = (config: unknown, run: (dir: string) => void): void => {
    const dir = tempDir("selfcleanup-hygiene-")
    try {
      mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
      writeFileSync(join(dir, ".goal-loop", "coordinator", "config.json"), JSON.stringify(config))
      run(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  test("the env override wins with repo-relative paths and rejects escapes", () => {
    const dir = tempDir("selfcleanup-hygiene-")
    try {
      expect(hygieneScriptOf(dir, dir, "tools/hygiene.sh")).toBe(join(dir, "tools", "hygiene.sh"))
      expect(() => hygieneScriptOf(dir, dir, "/opt/hygiene.sh")).toThrow(/repo-relative/)
      expect(() => hygieneScriptOf(dir, dir, "../outside.sh")).toThrow(/repo-relative/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("no config resolves the shipped default skill and script", () => {
    const dir = tempDir("selfcleanup-hygiene-")
    try {
      expect(hygieneScriptOf(dir, dir, undefined)).toBe(join(dir, ".agents", "skills", "clean-code-habits", "scripts", "code-hygiene.sh"))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a rotated cleancode.skill moves the default script under that skill", () => {
    withConfig({ cleancode: { skill: "house-style" } }, (dir) => {
      expect(hygieneScriptOf(dir, dir, undefined)).toBe(join(dir, ".agents", "skills", "house-style", "scripts", "code-hygiene.sh"))
    })
  })

  test("a configured script resolves inside the rotated skill and rejects escapes", () => {
    withConfig({ cleancode: { skill: "house-style", hygieneScript: "scripts/check.sh" } }, (dir) => {
      expect(hygieneScriptOf(dir, dir, undefined)).toBe(join(dir, ".agents", "skills", "house-style", "scripts", "check.sh"))
    })
    withConfig({ cleancode: { hygieneScript: "/opt/hygiene.sh" } }, (dir) => {
      expect(() => hygieneScriptOf(dir, dir, undefined)).toThrow(/repo-relative/)
    })
    withConfig({ cleancode: { skill: "../outside", hygieneScript: "hygiene.sh" } }, (dir) => {
      expect(() => hygieneScriptOf(dir, dir, undefined)).toThrow(/repo-relative/)
    })
  })

  test("a hygiene symlink that escapes the repository is refused", () => {
    const dir = tempDir("selfcleanup-hygiene-")
    const outside = tempDir("selfcleanup-hygiene-outside-")
    try {
      const scripts = join(dir, ".agents", "skills", "clean-code-habits", "scripts")
      const script = join(scripts, "code-hygiene.sh")
      const outsideScript = join(outside, "hygiene.sh")
      mkdirSync(scripts, { recursive: true })
      writeFileSync(outsideScript, "exit 0\n")
      symlinkSync(outsideScript, script)
      expect(() => hygieneScriptOf(dir, dir, undefined)).toThrow(/not contained|escapes/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })

  test("a malformed config falls back to the shipped default", () => {
    withConfig({ cleancode: { skill: 7, hygieneScript: [] } }, (dir) => {
      expect(hygieneScriptOf(dir, dir, undefined)).toBe(join(dir, ".agents", "skills", "clean-code-habits", "scripts", "code-hygiene.sh"))
    })
  })
})

describe("runSelfcleanup on a temp checkout", () => {
  test("ledger + runtime + hygiene + compile steps report without touching a git-less tree's tracked files", () => {
    const dir = tempDir("selfcleanup-run-")
    try {
      const mainRoot = dir
      const ledgerPath = join(mainRoot, ".goal-loop", "coordinator", "advancement.jsonl")
      mkdirSync(join(mainRoot, ".goal-loop", "coordinator"), { recursive: true })
      writeFileSync(ledgerPath, largeLedger())

      const dry = runSelfcleanup({ root: dir, mainRoot, apply: false, only: ["ledger", "runtime", "hygiene", "compile"] })
      expect(dry.failed).toBe(false)
      expect(dry.lines).toEqual([
        expect.stringContaining("ledger: pending"),
        expect.stringContaining("compile: skipped"),
        expect.stringContaining("hygiene: skipped"),
        expect.stringContaining("runtime: ok"),
      ])
      expect(statSync(ledgerPath).size).toBeGreaterThan(LEDGER_TAIL_MAX_BYTES)

      const applied = runSelfcleanup({ root: dir, mainRoot, apply: true, only: ["ledger"] })
      expect(applied.failed).toBe(false)
      expect(applied.lines[0]).toContain("ledger: fixed")
      expect(statSync(join(mainRoot, ".goal-loop", "coordinator", "advancement.archive.jsonl")).size).toBeGreaterThan(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("parseObjectCounts / needsObjectPacking", () => {
  const sample = "count: 12\nsize: 48\nin-pack: 22005\nsize-pack: 14208\npacks: 2\nprune-packable: 0\ngarbage: 0\nsize-garbage: 0\n"

  test("parses the five readings the git step plans on", () => {
    expect(parseObjectCounts(sample)).toEqual({ loose: 12, looseKiB: 48, packed: 22005, packedKiB: 14208, packs: 2 })
  })

  test("a missing reading throws instead of reading as zero", () => {
    expect(() => parseObjectCounts("count: 1\nsize: 2\nin-pack: 3\npacks: 0\n")).toThrow('missing "size-pack"')
    expect(() => parseObjectCounts("count: 1\nsize: 2\nin-pack: 3\nsize-pack: 4\n")).toThrow('missing "packs"')
  })

  test("the threshold is strict: exactly at the cap does not pack", () => {
    const counts = { loose: LOOSE_OBJECTS_MAX, looseKiB: 1, packed: 0, packedKiB: 0, packs: 0 }
    expect(needsObjectPacking(counts)).toBe(false)
    expect(needsObjectPacking({ ...counts, loose: LOOSE_OBJECTS_MAX + 1 })).toBe(true)
    expect(needsObjectPacking({ ...counts, loose: 5 }, 4)).toBe(true)
  })
})

describe("runSelfcleanup git step", () => {
  const git = (dir: string, ...args: string[]): string =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()

  /** A repo with a few commits of loose objects and one orphan commit no ref points at. */
  function gitFixture(prefix: string): { dir: string; orphan: string } {
    const dir = tempDir(prefix)
    git(dir, "init", "-q")
    git(dir, "config", "user.email", "test@example.com")
    git(dir, "config", "user.name", "test")
    for (let index = 0; index < 3; index++) {
      writeFileSync(join(dir, `f${index}.txt`), `line ${index}\n`)
      git(dir, "add", `f${index}.txt`)
      git(dir, "commit", "-qm", `c${index}`)
    }
    writeFileSync(join(dir, "lost.txt"), "unmerged work\n")
    git(dir, "add", "lost.txt")
    git(dir, "commit", "-qm", "lost")
    const orphan = git(dir, "rev-parse", "HEAD")
    git(dir, "reset", "-q", "--hard", "HEAD^")
    return { dir, orphan }
  }

  test("dry run reports loose objects without packing; apply packs them and keeps the orphan commit", () => {
    const { dir, orphan } = gitFixture("selfcleanup-git-run-")
    try {
      const before = parseObjectCounts(git(dir, "count-objects", "-v"))
      expect(before.loose).toBeGreaterThan(0)

      const dry = runSelfcleanup({ root: dir, mainRoot: dir, apply: false, only: ["git"], looseObjectsMax: 0 })
      expect(dry.failed).toBe(false)
      expect(dry.lines).toEqual([expect.stringContaining("git: pending")])
      expect(parseObjectCounts(git(dir, "count-objects", "-v"))).toEqual(before)

      const applied = runSelfcleanup({ root: dir, mainRoot: dir, apply: true, only: ["git"], looseObjectsMax: 0 })
      expect(applied.failed).toBe(false)
      expect(applied.lines).toEqual([expect.stringContaining("git: fixed")])
      // Every object survives the repack: the orphan commit lives in the cruft pack (or stays
      // loose on a git without --cruft), never deleted.
      expect(() => git(dir, "cat-file", "-e", orphan)).not.toThrow()
      const after = parseObjectCounts(git(dir, "count-objects", "-v"))
      expect(after.loose).toBeLessThan(before.loose)
      expect(after.packs).toBeGreaterThan(0)

      const again = runSelfcleanup({ root: dir, mainRoot: dir, apply: true, only: ["git"] })
      expect(again.failed).toBe(false)
      expect(again.lines).toEqual([expect.stringContaining("git: ok")])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("below the threshold nothing is packed", () => {
    const { dir } = gitFixture("selfcleanup-git-below-")
    try {
      const before = parseObjectCounts(git(dir, "count-objects", "-v"))
      const report = runSelfcleanup({ root: dir, mainRoot: dir, apply: true, only: ["git"] })
      expect(report.failed).toBe(false)
      expect(report.lines).toEqual([expect.stringContaining("git: ok")])
      expect(parseObjectCounts(git(dir, "count-objects", "-v"))).toEqual(before)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a directory that is not a repository is skipped", () => {
    const dir = tempDir("selfcleanup-git-none-")
    try {
      const report = runSelfcleanup({ root: dir, mainRoot: dir, apply: true, only: ["git"] })
      expect(report.failed).toBe(false)
      expect(report.lines).toEqual(["git: skipped — not a git repository"])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
