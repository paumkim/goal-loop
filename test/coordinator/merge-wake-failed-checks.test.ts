import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  latestAdvancementFailure,
  parseJsonStream,
  readAdvancementLedger,
  type AdvancementRecord,
} from "../../src/core/coordinator/advancement-ledger.ts"
import { MERGE_WAKE_PREFIX } from "../../src/core/coordinator/coordinator-wait.ts"
import { mergeTurnWakeTextWithFailedChecks, mergeTurnWakeTextWithUnverifiedChecks } from "../../src/core/coordinator/merge-wake-failed-checks.ts"
import { startStandbyWatcher } from "../../src/plugin/hooks/index.ts"

const check = (id: string, ok: string) => ({ id, ok, detail: "", fix: "" })

const record = (slug: string, verdict: string, checks: ReturnType<typeof check>[]): AdvancementRecord => ({ slug, verdict, checks })

/** Records-only view for assertions written before the read grew an explicit completeness state. */
const readLedger = async (...args: Parameters<typeof readAdvancementLedger>): Promise<readonly AdvancementRecord[]> =>
  (await readAdvancementLedger(...args)).records

describe("mergeTurnWakeTextWithFailedChecks", () => {
  test("keeps the merge-turn prefix, names the failed checks, and says to fix before merging", () => {
    const wake = mergeTurnWakeTextWithFailedChecks("ignore-agents-tasks", "coordinator", ["tested"])
    expect(wake.startsWith(`${MERGE_WAKE_PREFIX}ignore-agents-tasks`)).toBe(true)
    expect(wake).toContain("tested")
    expect(wake).toContain("failed advancement checklist")
    expect(wake).toContain("Do not run merge-next yet")
    expect(wake).toContain("Fix named items in the lease, commit on the lease branch")
    expect(wake).toContain("merge-next --wait --target ignore-agents-tasks")
    expect(wake).toContain("no re-submit needed")
    // The failed-check variant must not repeat the blind merge-now wording.
    expect(wake).not.toContain("Merge now — no pre-checks")
    expect(wake).not.toContain("as your first and only action")
    expect(wake).not.toContain("no pre-checks")
  })

  test("names every failed check", () => {
    const wake = mergeTurnWakeTextWithFailedChecks("x", "coordinator", ["tested", "declared", "cleancode"])
    expect(wake).toContain("tested, declared, cleancode")
  })

  test("names the lease's own main repo when given, matching the merge-now wording", () => {
    const wake = mergeTurnWakeTextWithFailedChecks("x", "coordinator", ["tested"], "/repo")
    expect(wake).toContain("from the main repo at `/repo`")
    expect(mergeTurnWakeTextWithFailedChecks("x", "coordinator", ["tested"])).toContain("from the main repo. The lease stays submitted")
  })
})

describe("latestAdvancementFailure", () => {
  test("returns failed check ids of the latest verdict for the slug", () => {
    const records = [
      record("a", "no", [check("tested", "no"), check("green", "yes")]),
      record("b", "no", [check("declared", "no")]),
    ]
    expect(latestAdvancementFailure(records, "a")).toEqual(["tested"])
    expect(latestAdvancementFailure(records, "b")).toEqual(["declared"])
    expect(latestAdvancementFailure(records, "missing")).toEqual([])
  })

  test("a later green verdict for the same slug clears an earlier failure", () => {
    const records = [
      record("a", "no", [check("tested", "no")]),
      record("a", "yes", [check("tested", "yes")]),
    ]
    expect(latestAdvancementFailure(records, "a")).toEqual([])
  })

  test("a later failed verdict supersedes an earlier green one", () => {
    const records = [
      record("a", "yes", [check("tested", "yes")]),
      record("a", "no", [check("cleancode", "no")]),
    ]
    expect(latestAdvancementFailure(records, "a")).toEqual(["cleancode"])
  })
})

describe("parseJsonStream", () => {
  test("parses concatenated pretty-printed objects, not just strict JSONL", () => {
    const text = `{\n  "a": 1\n}\n{\n  "b": { "x": "}{ \\" }" }\n}\n` + `not json\n{\n "c": 2 }`
    const values = parseJsonStream(text)
    expect(values).toEqual([{ a: 1 }, { b: { x: `}{ " }` } }, { c: 2 }])
  })
})

describe("readAdvancementLedger", () => {
  test("reads the append-only ledger next to coordinator state; missing file yields no records", async () => {
    const dir = mkdtempSync(join(tmpdir(), "advancement-ledger-"))
    try {
      const ledger = join(dir, "advancement.jsonl")
      const pretty = JSON.stringify(record("ignore-agents-tasks", "no", [check("tested", "no"), check("green", "yes")]), null, 2)
      writeFileSync(ledger, `${pretty}\n${JSON.stringify(record("ignore-agents-tasks", "no", [check("declared", "no")]), null, 2)}\n`)
      const records = await readLedger(ledger)
      expect(records).toHaveLength(2)
      expect(latestAdvancementFailure(records, "ignore-agents-tasks")).toEqual(["declared"])
      expect(await readLedger(join(dir, "nope.jsonl"))).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a non-missing read failure is reported through onError; a missing file stays silent", async () => {
    // A directory where the ledger file belongs fails with EISDIR, not ENOENT. Folding that to []
    // silently read as "no verdict recorded" and re-sent a bare merge-now wake with no trace.
    const dir = mkdtempSync(join(tmpdir(), "advancement-ledger-"))
    try {
      const reported: unknown[] = []
      const onError = (error: unknown) => {
        reported.push(error)
      }
      expect(await readLedger(join(dir, "nope.jsonl"), onError)).toEqual([])
      expect(reported).toEqual([])

      mkdirSync(join(dir, "advancement.jsonl"))
      expect(await readLedger(join(dir, "advancement.jsonl"), onError)).toEqual([])
      expect(reported).toHaveLength(1)
      expect(String(reported[0])).toContain("EISDIR")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a malformed span and a shape-invalid record are reported once, valid records still read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "advancement-ledger-"))
    try {
      const ledger = join(dir, "advancement.jsonl")
      const valid = JSON.stringify(record("slug-a", "no", [check("green", "no")]), null, 2)
      // `{oops}` is a balanced span that fails JSON.parse; `{"slug":"slug-b"}` parses but is shape-invalid.
      writeFileSync(ledger, `${valid}\n{oops}\n${JSON.stringify({ slug: "slug-b" })}\n`)
      const reported: unknown[] = []
      const records = await readLedger(ledger, (error) => {
        reported.push(error)
      })
      expect(records).toHaveLength(1)
      expect(records[0]!.slug).toBe("slug-a")
      expect(reported).toHaveLength(1)
      expect(String(reported[0])).toContain("invalid shape")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("an unterminated final record is reported without dropping valid records", async () => {
    const dir = mkdtempSync(join(tmpdir(), "advancement-ledger-"))
    try {
      const ledger = join(dir, "advancement.jsonl")
      const valid = JSON.stringify(record("slug-a", "no", [check("green", "no")]), null, 2)
      writeFileSync(ledger, `${valid}\n{"slug":"slug-b"`)
      const reported: unknown[] = []
      const records = await readLedger(ledger, (error) => {
        reported.push(error)
      })
      expect(records.map((entry) => entry.slug)).toEqual(["slug-a"])
      expect(reported).toHaveLength(1)
      expect(String(reported[0])).toContain("malformed span")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("the bounded tail keeps the newest verdicts and skips the partial first record silently", async () => {
    const dir = mkdtempSync(join(tmpdir(), "advancement-ledger-"))
    try {
      const ledger = join(dir, "advancement.jsonl")
      const entries = Array.from({ length: 20 }, (_, index) =>
        JSON.stringify(record(`slug-${String(index).padStart(2, "0")}`, "no", [check("tested", "no")]), null, 2),
      )
      writeFileSync(ledger, `${entries.join("\n")}\n`)
      const size = statSync(ledger).size
      const reported: unknown[] = []
      const tail = await readLedger(ledger, (error) => { reported.push(error) }, Math.floor(size / 4))
      expect(tail.length).toBeGreaterThan(0)
      expect(tail.length).toBeLessThan(20)
      // Only complete records: alignment drops the record the window cut in half.
      for (const entry of tail) expect(entry.slug).toMatch(/^slug-\d{2}$/)
      expect(tail.at(-1)!.slug).toBe("slug-19")
      expect(latestAdvancementFailure(tail, "slug-19")).toEqual(["tested"])
      // The cut record is an alignment artifact, not corruption: nothing is reported.
      expect(reported).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("keeps a complete first record when the tail starts exactly at its boundary", async () => {
    const dir = mkdtempSync(join(tmpdir(), "advancement-ledger-"))
    try {
      const ledger = join(dir, "advancement.jsonl")
      for (const pretty of [false, true]) {
        const entries = [
          JSON.stringify(record("slug-0", "yes", [check("tested", "yes")]), null, pretty ? 2 : 0),
          JSON.stringify(record("slug-1", "no", [check("tested", "no")]), null, pretty ? 2 : 0),
          JSON.stringify(record("slug-2", "yes", [check("tested", "yes")]), null, pretty ? 2 : 0),
        ]
        const text = `${entries.join("\n")}\n`
        writeFileSync(ledger, text)
        const firstPrefix = `${entries[0]!}\n`
        const maxBytes = Buffer.byteLength(text) - Buffer.byteLength(firstPrefix)
        const reported: unknown[] = []
        const records = await readLedger(ledger, (error) => { reported.push(error) }, maxBytes)
        expect(records.map((entry) => entry.slug)).toEqual(["slug-1", "slug-2"])
        expect(latestAdvancementFailure(records, "slug-1")).toEqual(["tested"])
        expect(reported).toEqual([])
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a malformed span inside the kept window is still reported once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "advancement-ledger-"))
    try {
      const ledger = join(dir, "advancement.jsonl")
      const entries = Array.from({ length: 10 }, (_, index) =>
        JSON.stringify(record(`slug-${index}`, "no", [check("green", "no")]), null, 2),
      )
      writeFileSync(ledger, `${entries.join("\n")}\n{oops}\n${JSON.stringify(record("slug-last", "no", [check("declared", "no")]), null, 2)}\n`)
      const size = statSync(ledger).size
      const reported: unknown[] = []
      const records = await readLedger(ledger, (error) => { reported.push(error) }, Math.floor(size / 3))
      expect(records.at(-1)!.slug).toBe("slug-last")
      expect(reported).toHaveLength(1)
      expect(String(reported[0])).toContain("malformed span")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a window with no record boundary falls back to the whole file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "advancement-ledger-"))
    try {
      const ledger = join(dir, "advancement.jsonl")
      const entries = Array.from({ length: 5 }, (_, index) =>
        JSON.stringify(record(`slug-${index}`, "no", [check("tested", "no")]), null, 2),
      )
      writeFileSync(ledger, `${entries.join("\n")}\n`)
      const records = await readLedger(ledger, undefined, 8)
      expect(records).toHaveLength(5)
      expect(records[0]!.slug).toBe("slug-0")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a throwing onError hook does not break the read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "advancement-ledger-"))
    try {
      mkdirSync(join(dir, "advancement.jsonl"))
      const records = await readLedger(join(dir, "advancement.jsonl"), () => {
        throw new Error("hook failed")
      })
      expect(records).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("standby watcher uses failed-check wording", () => {
  test("a recorded NO advancement verdict re-wakes with fix-first wording, not merge-now", async () => {
    const dir = mkdtempSync(join(tmpdir(), "merge-wake-failed-"))
    try {
      mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
      const statePath = join(dir, ".goal-loop/coordinator/state.json")
      writeFileSync(statePath, JSON.stringify({
        version: 1,
        leases: { lease: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z", agent: "ses_owner" } },
        mergeLock: null,
      }))
      writeFileSync(join(dir, ".goal-loop/coordinator/advancement.jsonl"), `${JSON.stringify(record("lease", "no", [check("tested", "no"), check("green", "yes")]), null, 2)}\n`)

      const prompts: Array<{ sessionID: string; text: string; delivery: string }> = []
      const storage = new Map<string, unknown>()
      const ctx = {
        storage: {
          scan: async ({ prefix }: { prefix: string }) => ({
            entries: [...storage.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
          }),
          set: async (key: string, value: unknown) => void storage.set(key, value),
          remove: async (key: string) => void storage.delete(key),
        },
        session: { prompt: async (input: { sessionID: string; text: string; delivery: string }) => void prompts.push(input) },
      }
      let tick: () => void = () => {}
      const real = globalThis.setInterval
      ;(globalThis as any).setInterval = (fn: () => void) => { tick = fn; return { unref() {} } }
      startStandbyWatcher({
        ctx,
        log: { warn: () => {} },
        probe: false,
        coordinatorStatePath: statePath,
        coordinatorBin: "coordinator",
        controller: { isExecuting: () => false },
        isBusy: async () => false,
        messaging: { send: async () => {} },
        addStandby: () => {},
        releaseStandby: () => {},
      } as any)
      globalThis.setInterval = real

      tick()
      for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0))

      expect(prompts).toHaveLength(1)
      const text = prompts[0]!.text
      expect(text.startsWith(`${MERGE_WAKE_PREFIX}lease`)).toBe(true)
      expect(text).toContain("tested")
      expect(text).toContain("Do not run merge-next yet")
      expect(text).not.toContain("Merge now — no pre-checks")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("advancement ledger completeness", () => {
  test("a full read is complete and a tail read is a tail-window, never degraded", async () => {
    const dir = mkdtempSync(join(tmpdir(), "advancement-completeness-"))
    try {
      const ledger = join(dir, "advancement.jsonl")
      const entries = Array.from({ length: 10 }, (_, index) =>
        JSON.stringify(record(`slug-${index}`, "no", [check("tested", "no")]), null, 2),
      )
      writeFileSync(ledger, `${entries.join("\n")}\n`)
      expect((await readAdvancementLedger(ledger)).completeness).toEqual({ kind: "complete" })
      const tail = await readAdvancementLedger(ledger, undefined, Math.floor(statSync(ledger).size / 3))
      expect(tail.completeness).toEqual({ kind: "tail-window" })
      // The window is aligned to records: no span is dropped, so it is not degraded.
      expect(tail.records.length).toBeGreaterThan(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a dropped span marks the read degraded instead of reading as no verdict", async () => {
    const dir = mkdtempSync(join(tmpdir(), "advancement-completeness-"))
    try {
      const ledger = join(dir, "advancement.jsonl")
      writeFileSync(ledger, `${JSON.stringify(record("slug-a", "yes", [check("green", "yes")]), null, 2)}\n{oops}\n`)
      const read = await readAdvancementLedger(ledger, () => {})
      expect(read.records.map((entry) => entry.slug)).toEqual(["slug-a"])
      expect(read.completeness.kind).toBe("degraded")
      if (read.completeness.kind === "degraded") expect(read.completeness.reason).toContain("malformed span")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("mergeTurnWakeTextWithUnverifiedChecks", () => {
  test("keeps the merge-turn prefix and asks for the checklist instead of claiming an outcome", () => {
    const wake = mergeTurnWakeTextWithUnverifiedChecks("x", "coordinator")
    expect(wake.startsWith(`${MERGE_WAKE_PREFIX}x`)).toBe(true)
    expect(wake).toContain("could not be read completely")
    expect(wake).toContain("re-run the advancement checklist")
    expect(wake).toContain("merge-next --wait --target x")
    // It must not claim either a clean or a failed last attempt.
    expect(wake).not.toContain("Merge now — no pre-checks")
    expect(wake).not.toContain("those checks are still failing")
  })
})
