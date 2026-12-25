/**
 * backlog-harvest upserts classified TODO markers into the live ledger.
 * Dry-run and dedupe are the safety contract: existing items are never reopened or
 * overwritten, and a marker that only moved lines must not duplicate.
 */
import { afterAll, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  addItem,
  candidateToItem,
  listCandidates,
  loadLedger,
  parseItem,
  saveLedger,
  triageOrder,
  upsertItem,
  upsertItems,
  type BacklogLedger,
} from "../../script/diag/backlog-harvest.ts"
import { classifyTodoCandidates, type TodoCandidate } from "../../src/core/telemetry/todo-candidates.ts"
import { fileResearchFinding, isNoResearchFindingReport, RESEARCH_FINDING_PREFIX } from "../../src/runtime/research-backlog.ts"

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "goal-backlog-"))
  scratchDirs.push(dir)
  return dir
}

interface ResearchTestLedger extends Record<string, unknown> {
  items: Array<Record<string, unknown>>
}

function researchBaseFinding(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "research-one",
    title: "Research title",
    finding: "Observed finding",
    improvement: "Suggested improvement",
    evidence: ["local evidence"],
    ...overrides,
  }
}

function researchMarker(value: unknown): string {
  return `Research report prose\n${RESEARCH_FINDING_PREFIX}${JSON.stringify(value)}`
}

function researchBacklogPath(root: string): string {
  return join(root, "docs", "improvement-backlog.json")
}

function readResearchLedger(root: string): ResearchTestLedger {
  return JSON.parse(readFileSync(researchBacklogPath(root), "utf8")) as ResearchTestLedger
}

const candidate = (extra: Partial<TodoCandidate> = {}): TodoCandidate => ({
  id: "todo-src-worker-ts-2",
  marker: "FIXME",
  path: "src/worker.ts",
  line: 2,
  payload: "narrow the timeout before release",
  ...extra,
})

const emptyLedger = (): BacklogLedger => ({
  version: 1,
  updatedAt: "2026-01-01T00:00:00.000Z",
  description: "test ledger",
  items: [],
})

describe("candidateToItem", () => {
  test("maps a marker to an open item with marker-based priority and location evidence", () => {
    expect(candidateToItem(candidate())).toMatchObject({
      id: "todo-src-worker-ts-2",
      category: "todo-marker",
      priority: 2,
      status: "open",
      evidence: ["src/worker.ts:2"],
    })
    expect(candidateToItem(candidate({ marker: "TODO" })).priority).toBe(3)
    expect(candidateToItem(candidate({ marker: "XXX" })).priority).toBe(4)
    expect(candidateToItem(candidate({ marker: "BUG" })).priority).toBe(2)
    expect(candidateToItem(candidate({ marker: "OPTIMIZE" })).priority).toBe(4)
  })

  test("marks harvested items with their provenance source", () => {
    expect(candidateToItem(candidate()).source).toBe("marker")
    expect(candidateToItem(candidate())).not.toHaveProperty("reporter")
  })
})

describe("provenance", () => {
  test("parseItem keeps source, reporter and context, and rejects empty provenance", () => {
    const item = parseItem({
      id: "feedback-x",
      title: "X",
      finding: "f",
      improvement: "i",
      source: "agent",
      reporter: "wt-x",
      context: "branch=wt/x",
    })
    expect(item).toMatchObject({ source: "agent", reporter: "wt-x", context: "branch=wt/x" })
    expect(parseItem({ id: "x", title: "X", finding: "f", improvement: "i" })).not.toHaveProperty("source")
    expect(() => parseItem({ id: "x", title: "X", finding: "f", improvement: "i", source: "" })).toThrow(/non-empty/)
  })

  test("addItem persists provenance through a ledger round trip", () => {
    const path = join(scratch(), "improvement-backlog.json")
    addItem(path, {
      id: "feedback-y",
      title: "Y",
      finding: "f",
      improvement: "i",
      source: "agent",
      reporter: "main",
      context: "cwd=/tmp",
    })
    expect(loadLedger(path).items[0]).toMatchObject({ source: "agent", reporter: "main", context: "cwd=/tmp" })
  })
})

describe("stdin item intake", () => {
  test("accepts valid JSON but rejects input over 64 KiB without writing it", () => {
    const root = scratch()
    const script = join(import.meta.dir, "..", "..", "script", "diag", "backlog-harvest.ts")
    const run = (input: string) => spawnSync(process.execPath, [script, "--root", root, "--add", "-"], {
      input,
      encoding: "utf8",
      timeout: 30_000,
    })
    const raw = { id: "stdin-small", title: "Small", finding: "f", improvement: "i" }
    const accepted = run(JSON.stringify(raw))
    expect(accepted.status).toBe(0)

    const oversized = run(JSON.stringify({ ...raw, id: "stdin-huge", title: "x".repeat(64 * 1024) }))
    expect(oversized.status).toBe(1)
    expect(oversized.stderr).toContain("stdin exceeds 65536 bytes")
    expect(loadLedger(join(root, "docs", "improvement-backlog.json")).items.map((item) => item.id)).toEqual(["stdin-small"])
  })
})

describe("upsertItems", () => {
  test("adds new candidates once and is idempotent", () => {
    const first = upsertItems(emptyLedger(), [candidate()])
    expect(first.added).toBe(1)
    expect(first.ledger.items).toHaveLength(1)

    const second = upsertItems(first.ledger, [candidate()])
    expect(second.added).toBe(0)
    expect(second.ledger.items).toHaveLength(1)
  })

  test("dedupes a marker that moved lines by path+payload, and never reopens a done item", () => {
    const moved = candidate({ id: "todo-src-worker-ts-99", line: 99 })
    const first = upsertItems(emptyLedger(), [candidate()])
    expect(upsertItems(first.ledger, [moved]).added).toBe(0)

    const firstItem = first.ledger.items[0]
    if (!firstItem) throw new Error("expected the first harvest to add one item")
    const done: BacklogLedger = { ...first.ledger, items: [{ ...firstItem, status: "done" }] }
    const reopened = upsertItems(done, [candidate()])
    expect(reopened.added).toBe(0)
    expect(reopened.ledger.items[0]).toMatchObject({ status: "done" })
  })

  test("upsertItems tolerates missing, string, and non-string dedupeKeys without iterating a string", () => {
    const baseItem = candidateToItem(candidate({ id: "other-1" }))
    const withStringKeys = {
      ...emptyLedger(),
      items: [{ ...baseItem, dedupeKeys: "todo-src-worker-ts-2" as unknown as string[] }],
    }
    // A string dedupeKeys is treated as empty, so it cannot dedupe by its characters.
    expect(upsertItems(withStringKeys, [candidate()]).added).toBe(1)

    const { dedupeKeys: _dropped, ...withoutKeys } = baseItem
    const missingKeys = { ...emptyLedger(), items: [withoutKeys] } as unknown as BacklogLedger
    expect(upsertItems(missingKeys, [candidate()]).added).toBe(1)

    const nonStringKeys = {
      ...emptyLedger(),
      items: [{ ...baseItem, dedupeKeys: [42, null] as unknown as string[] }],
    }
    expect(() => upsertItems(nonStringKeys, [candidate()])).not.toThrow()
    expect(upsertItems(nonStringKeys, [candidate()]).added).toBe(1)
  })
})

describe("loadLedger/saveLedger", () => {
  test("a missing ledger loads empty, a saved ledger round-trips, malformed JSON throws", () => {
    const path = join(scratch(), "improvement-backlog.json")
    expect(loadLedger(path).items).toEqual([])

    const { ledger } = upsertItems(loadLedger(path), [candidate()])
    saveLedger(path, ledger)
    expect(loadLedger(path).items.map((item) => item.id)).toEqual(["todo-src-worker-ts-2"])
    expect(JSON.parse(readFileSync(path, "utf8")).items).toHaveLength(1)

    writeFileSync(path, "{not json")
    expect(() => loadLedger(path)).toThrow()
  })

  test("a present dedupeKeys must be an array of strings; a missing one loads", () => {
    const path = join(scratch(), "improvement-backlog.json")
    const ledgerWith = (item: Record<string, unknown>) =>
      JSON.stringify({ version: 1, updatedAt: "2026-01-01T00:00:00.000Z", description: "x", items: [item] })

    writeFileSync(path, ledgerWith({ id: "a", status: "open", dedupeKeys: "abc" }))
    expect(() => loadLedger(path)).toThrow(/invalid backlog ledger/)
    expect(() => loadLedger(path)).toThrow(/dedupeKeys/)

    writeFileSync(path, ledgerWith({ id: "a", status: "open", dedupeKeys: ["ok", 7] }))
    expect(() => loadLedger(path)).toThrow(/dedupeKeys/)

    writeFileSync(path, ledgerWith({ id: "a", status: "open", dedupeKeys: null }))
    expect(() => loadLedger(path)).toThrow(/dedupeKeys/)

    writeFileSync(path, ledgerWith({ id: "a", status: "open" }))
    expect(loadLedger(path).items[0]?.id).toBe("a")
  })
})

describe("parseItem", () => {
  const raw = { id: "my-item", title: "A finding", finding: "what is wrong", improvement: "what to do" }

  test("fills the defaults for a minimal item", () => {
    expect(parseItem(raw)).toEqual({
      id: "my-item",
      title: "A finding",
      category: "manual",
      priority: 3,
      impact: "medium",
      risk: "medium",
      status: "open",
      finding: "what is wrong",
      improvement: "what to do",
      evidence: [],
      dedupeKeys: [],
      related: [],
    })
  })

  test("keeps explicit fields", () => {
    const full = parseItem({ ...raw, priority: 2, impact: "high", risk: "low", status: "done", evidence: ["a"], dedupeKeys: ["k"], related: ["r"] })
    expect(full).toMatchObject({ priority: 2, impact: "high", risk: "low", status: "done", evidence: ["a"], dedupeKeys: ["k"], related: ["r"] })
  })

  test("rejects a non-object, an unknown field, and each malformed field", () => {
    expect(() => parseItem([])).toThrow(/JSON object/)
    expect(() => parseItem({ ...raw, improvements: "typo" })).toThrow(/unknown field/)
    expect(() => parseItem({ ...raw, priority: 5 })).toThrow(/priority/)
    expect(() => parseItem({ ...raw, impact: "huge" })).toThrow(/impact/)
    expect(() => parseItem({ ...raw, status: "closed" })).toThrow(/status/)
    expect(() => parseItem({ ...raw, title: "  " })).toThrow(/title/)
    expect(() => parseItem({ ...raw, evidence: "a" })).toThrow(/evidence/)
  })
})

describe("upsertItem/addItem", () => {
  test("a matching id or dedupe key replaces the item in place instead of appending", () => {
    const item = parseItem({ id: "a", title: "A", finding: "f", improvement: "i" })
    const first = upsertItem(emptyLedger(), item)
    expect(first.action).toBe("added")
    expect(first.ledger.items).toHaveLength(1)

    const byId = upsertItem(first.ledger, { ...item, title: "A2" })
    expect(byId.action).toBe("updated")
    expect(byId.ledger.items).toHaveLength(1)
    expect(byId.ledger.items[0]?.title).toBe("A2")

    const byKey = upsertItem(first.ledger, { ...item, id: "b", dedupeKeys: ["a"] })
    expect(byKey.action).toBe("updated")
    expect(byKey.ledger.items[0]?.id).toBe("b")
  })

  test("does not merge items whose dedupe keys normalize to empty", () => {
    const first = parseItem({ id: "a", title: "A", finding: "f", improvement: "i", dedupeKeys: ["!!!"] })
    const second = parseItem({ id: "b", title: "B", finding: "f", improvement: "i", dedupeKeys: ["???"] })
    const upserted = upsertItem(upsertItem(emptyLedger(), first).ledger, second)

    expect(upserted.action).toBe("added")
    expect(upserted.ledger.items.map((item) => item.id)).toEqual(["a", "b"])
  })

  test("rejects an item with no usable normalized identity", () => {
    const item = parseItem({ id: "!!!", title: "A", finding: "f", improvement: "i" })
    expect(() => upsertItem(emptyLedger(), item)).toThrow(/normalized identity/)
  })

  test("addItem loads, upserts and saves one item", () => {
    const path = join(scratch(), "improvement-backlog.json")
    expect(addItem(path, { id: "x", title: "X", finding: "f", improvement: "i" })).toEqual({ action: "added", id: "x" })
    expect(loadLedger(path).items.map((item) => item.id)).toEqual(["x"])
    expect(addItem(path, { id: "x", title: "X2", finding: "f", improvement: "i", status: "done" })).toEqual({ action: "updated", id: "x" })
    expect(loadLedger(path).items[0]).toMatchObject({ title: "X2", status: "done" })
  })
})

describe("listCandidates (the belt feeder)", () => {
  const triageWith = (candidates: TodoCandidate[]) => () => ({ ...classifyTodoCandidates([]), candidates })

  test("separates open ledger items from not-yet-ledgered markers, writing nothing", () => {
    const path = join(scratch(), "improvement-backlog.json")
    const openItem = candidateToItem(candidate())
    const doneItem = { ...candidateToItem(candidate({ id: "todo-src-old-ts-1", path: "src/old.ts", line: 1 })), status: "done" }
    saveLedger(path, { ...emptyLedger(), items: [openItem, doneItem] })
    const before = readFileSync(path, "utf8")

    const freshCandidate = candidate({ id: "todo-src-new-ts-7", path: "src/new.ts", line: 7, payload: "watch the retry bound" })
    const { open, fresh } = listCandidates(scratch(), path, undefined, triageWith([candidate(), freshCandidate]))

    // The already-ledgered marker dedupes away; done items never read as open.
    expect(open.map((item) => item.id)).toEqual([openItem.id])
    expect(fresh.map((item) => item.id)).toEqual([freshCandidate.id])
    expect(readFileSync(path, "utf8")).toBe(before)
  })

  test("an empty ledger and no markers read as no candidates", () => {
    const path = join(scratch(), "improvement-backlog.json")
    expect(listCandidates(scratch(), path, undefined, triageWith([]))).toEqual({ open: [], fresh: [] })
  })

  test("lists agent and research filed items first, then by priority, then id", () => {
    const path = join(scratch(), "improvement-backlog.json")
    const marker = candidateToItem(candidate({ id: "todo-a", marker: "FIXME" }))
    const items = [
      marker,
      { ...marker, id: "feedback-low", priority: 4, source: "agent" },
      { ...marker, id: "todo-high", priority: 1 },
      { ...marker, id: "feedback-high", priority: 2, source: "agent" },
      { ...marker, id: "research-high", priority: 1, source: "research" },
    ]
    saveLedger(path, { ...emptyLedger(), items })
    const { open } = listCandidates(scratch(), path, undefined, triageWith([]))
    expect(open.map((item) => item.id)).toEqual(["research-high", "feedback-high", "feedback-low", "todo-high", "todo-a"])
  })

  test("breaks equal-priority id ties by code-unit order", () => {
    const marker = candidateToItem(candidate())
    const items = [
      { ...marker, id: "apple" },
      { ...marker, id: "Zebra" },
    ]

    expect(triageOrder(items).map((item) => item.id)).toEqual(["Zebra", "apple"])
  })
})

describe("--candidates CLI view", () => {
  const repoRoot = join(import.meta.dir, "..", "..")
  const view = (root: string, ...args: string[]) =>
    spawnSync("bun", [join(repoRoot, "script", "diag", "backlog-harvest.ts"), "--root", root, ...args], { cwd: repoRoot, encoding: "utf8" })

  test("bounds the view with --limit and states which priority is highest", () => {
    const root = scratch()
    expect(spawnSync("git", ["-C", root, "init", "-q"], { encoding: "utf8" }).status).toBe(0)
    const path = join(root, "docs", "improvement-backlog.json")
    const marker = candidateToItem(candidate())
    saveLedger(path, { ...emptyLedger(), items: [{ ...marker, id: "open-a" }, { ...marker, id: "open-b" }] })

    const bounded = view(root, "--candidates", "--limit", "1")
    expect(bounded.status).toBe(0)
    expect(bounded.stdout).toContain("open open-a")
    expect(bounded.stdout).not.toContain("open open-b")
    expect(bounded.stdout).toContain("(showing 1 of 2")
    expect(bounded.stdout).toContain("priority 1 is highest")

    const all = view(root, "--candidates", "--limit", "all")
    expect(all.stdout).toContain("open open-b")
    expect(all.stdout).not.toContain("showing")
  })
})

describe("ledger self-exclusion", () => {
  test("the live ledger is excluded from marker triage so its own payloads never feed back", () => {
    const result = classifyTodoCandidates([
      { path: "docs/improvement-backlog.json", text: '"finding": "TODO: narrow the timeout before release"' },
    ])
    expect(result.candidates).toEqual([])
  })
})

describe("the live ledger", () => {
  // The real docs/improvement-backlog.json is belt feeder input, so it must stay loadable and
  // unambiguous; a hand-filed item is pinned by content, not by status, so closing it later is
  // not a failure.
  const ledger = loadLedger(join(import.meta.dir, "..", "..", "docs", "improvement-backlog.json"))

  test("stays valid feeder input: unique ids, known statuses, string dedupe keys", () => {
    const ids = ledger.items.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const item of ledger.items) {
      expect(["open", "done"]).toContain(item.status)
      expect(item.dedupeKeys.every((key) => typeof key === "string"), `${item.id} dedupeKeys`).toBe(true)
    }
  })

  test("agent-feedback-channel carries its scoping decision and the cross-repo gap", () => {
    const item = ledger.items.find((entry) => entry.id === "agent-feedback-channel")
    expect(item).toBeDefined()
    if (item?.status !== "open") return
    expect(item.dedupeKeys).toEqual(["agent-feedback-channel"])
    expect(item.finding).toContain("per-repo")
    expect(item.improvement).toContain("Do not build a separate store, server or UI")
    expect(item.improvement).toContain("cross-repo routing")
  })

  test("work-watcher-cross-instance-stop keeps its reproduction and storage constraints", () => {
    const item = ledger.items.find((entry) => entry.id === "work-watcher-cross-instance-stop")
    expect(item).toBeDefined()
    if (!item) return
    expect(item.finding).toContain("B.noteReport")
    expect(item.evidence.join("\n")).toContain("sendsAfterStop=1")
    expect(item.improvement).toContain("StoragePort has no atomic compare-and-set")
  })
})

describe("research finding intake", () => {
  test("requires exactly one line-start marker and valid JSON", () => {
    const root = scratch()
    const valid = JSON.stringify(researchBaseFinding())

    expect(() => fileResearchFinding(root, "no marker")).toThrow(/exactly one/)
    expect(() => fileResearchFinding(root, `${RESEARCH_FINDING_PREFIX}${valid}\n${RESEARCH_FINDING_PREFIX}${valid}`)).toThrow(/exactly one/)
    expect(() => fileResearchFinding(root, ` ${RESEARCH_FINDING_PREFIX}${valid}`)).toThrow(/exactly one/)
    expect(() => fileResearchFinding(root, `${RESEARCH_FINDING_PREFIX}{not json`)).toThrow()
    expect(existsSync(researchBacklogPath(root))).toBe(false)
  })

  test("recognizes only the exact no-finding sentinel as marker-less success", () => {
    expect(isNoResearchFindingReport("  No research finding.\n")).toBe(true)
    expect(isNoResearchFindingReport("Research complete; no finding.")).toBe(false)
    expect(isNoResearchFindingReport("No research finding")).toBe(false)
  })

  test("adds a complete item with fixed research provenance and defaults", () => {
    const root = scratch()
    const outcome = fileResearchFinding(root, researchMarker(researchBaseFinding()))

    expect(outcome).toEqual({ action: "added", id: "research-one" })
    expect(readResearchLedger(root).items[0]).toMatchObject({
      id: "research-one",
      title: "Research title",
      category: "research",
      priority: 3,
      impact: "medium",
      risk: "low",
      status: "open",
      finding: "Observed finding",
      improvement: "Suggested improvement",
      evidence: ["local evidence"],
      dedupeKeys: ["research-one"],
      related: [],
      source: "research",
      reporter: "research-only",
    })
    expect(existsSync(`${researchBacklogPath(root)}.tmp`)).toBe(false)
  })

  test("files into the main checkout when the research flow runs in a linked worktree", () => {
    const main = scratch()
    const git = (...args: string[]): string => {
      const result = spawnSync("git", ["-C", main, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" })
      expect(result.status, result.stderr).toBe(0)
      return result.stdout.trim()
    }
    git("init", "-q", "-b", "dev")
    writeFileSync(join(main, "seed.txt"), "seed\n")
    git("add", "-A")
    git("commit", "-qm", "init")
    const wt = join(main, "wt")
    git("worktree", "add", "-q", "-b", "wt/research", wt, "dev")

    const outcome = fileResearchFinding(wt, researchMarker(researchBaseFinding()))

    expect(outcome).toEqual({ action: "added", id: "research-one" })
    // The worktree copy dies with the worktree; the main checkout ledger is the one read next.
    expect(existsSync(join(main, "docs", "improvement-backlog.json"))).toBe(true)
    expect(existsSync(join(wt, "docs", "improvement-backlog.json"))).toBe(false)
  })

  test("rejects attempts to supply provenance, status, or other unknown fields", () => {
    const root = scratch()
    for (const field of ["status", "source", "reporter", "category", "priority", "impact", "risk"]) {
      expect(() => fileResearchFinding(root, researchMarker(researchBaseFinding({ [field]: "forced" })))).toThrow(/unknown field/)
    }
    expect(existsSync(researchBacklogPath(root))).toBe(false)
  })

  test("rejects malformed, unknown, and oversized fields without writing", () => {
    const root = scratch()
    const invalid: unknown[] = [
      null,
      [],
      { ...researchBaseFinding(), unknown: true },
      { ...researchBaseFinding(), id: "a".repeat(81) },
      { ...researchBaseFinding(), title: "x".repeat(161) },
      { ...researchBaseFinding(), finding: "x".repeat(2001) },
      { ...researchBaseFinding(), improvement: "x".repeat(2001) },
      { ...researchBaseFinding(), evidence: [] },
      { ...researchBaseFinding(), evidence: Array.from({ length: 21 }, () => "evidence") },
      { ...researchBaseFinding(), evidence: [""] },
      { ...researchBaseFinding(), evidence: ["x".repeat(501)] },
      { ...researchBaseFinding(), dedupeKeys: Array.from({ length: 21 }, () => "key") },
      { ...researchBaseFinding(), dedupeKeys: [""] },
      { ...researchBaseFinding(), dedupeKeys: ["x".repeat(121)] },
      { ...researchBaseFinding(), related: "not-an-array" },
      { ...researchBaseFinding(), related: [""] },
    ]

    for (const invalidFinding of invalid) expect(() => fileResearchFinding(root, researchMarker(invalidFinding))).toThrow()
    expect(existsSync(researchBacklogPath(root))).toBe(false)
  })

  test("a non-slug id and bare-string evidence file tolerantly instead of failing the cycle", () => {
    const root = scratch()
    const outcome = fileResearchFinding(root, researchMarker({ ...researchBaseFinding(), id: "Not-A-Slug", evidence: "one quoted fact" }))
    expect(outcome).toEqual({ action: "added", id: "not-a-slug" })
    expect(readResearchLedger(root).items[0]?.evidence).toEqual(["one quoted fact"])
  })
})

describe("research backlog upsert", () => {
  test("adds, updates, and dedupes by normalized id or dedupe key", () => {
    const root = scratch()
    expect(fileResearchFinding(root, researchMarker(researchBaseFinding()))).toEqual({ action: "added", id: "research-one" })

    expect(fileResearchFinding(root, researchMarker(researchBaseFinding({ title: "Updated title" })))).toEqual({
      action: "updated",
      id: "research-one",
    })
    expect(readResearchLedger(root).items).toHaveLength(1)
    expect(readResearchLedger(root).items[0]?.title).toBe("Updated title")

    const byKey = fileResearchFinding(root, researchMarker(researchBaseFinding({ id: "research-two", dedupeKeys: ["Research One"], title: "By key" })))
    expect(byKey).toEqual({ action: "updated", id: "research-two" })
    expect(readResearchLedger(root).items).toHaveLength(1)
    expect(readResearchLedger(root).items[0]?.id).toBe("research-two")

    expect(fileResearchFinding(root, researchMarker(researchBaseFinding({ id: "research-three", dedupeKeys: ["other"] })))).toEqual({
      action: "added",
      id: "research-three",
    })
    expect(readResearchLedger(root).items).toHaveLength(2)
  })

  test("does not merge distinct findings when dedupe keys normalize to empty", () => {
    const root = scratch()
    expect(fileResearchFinding(root, researchMarker(researchBaseFinding({ id: "research-one", dedupeKeys: ["!!!"] })))).toEqual({
      action: "added",
      id: "research-one",
    })
    expect(fileResearchFinding(root, researchMarker(researchBaseFinding({ id: "research-two", dedupeKeys: ["???"] })))).toEqual({
      action: "added",
      id: "research-two",
    })
    expect(readResearchLedger(root).items.map((item) => item.id)).toEqual(["research-one", "research-two"])
  })

  test("skips a done match without reopening or modifying it", () => {
    const root = scratch()
    fileResearchFinding(root, researchMarker(researchBaseFinding({ id: "research-done" })))
    const path = researchBacklogPath(root)
    const ledger = readResearchLedger(root)
    ledger.items[0]!.status = "done"
    writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`)
    const before = readFileSync(path, "utf8")

    const outcome = fileResearchFinding(root, researchMarker(researchBaseFinding({ id: "new-id", dedupeKeys: ["Research Done"], title: "Reopen" })))
    expect(outcome).toEqual({ action: "skipped", id: "research-done" })
    expect(readFileSync(path, "utf8")).toBe(before)
  })

  test("preserves a done match when several items share the incoming keys", () => {
    const root = scratch()
    const path = researchBacklogPath(root)
    mkdirSync(join(root, "docs"), { recursive: true })
    const ledger = {
      version: 1,
      items: [
        { id: "research-one", status: "open" },
        { id: "research-done", status: "done", dedupeKeys: ["research-one"] },
      ],
    }
    writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`)
    const before = readFileSync(path, "utf8")

    expect(fileResearchFinding(root, researchMarker(researchBaseFinding()))).toEqual({ action: "skipped", id: "research-done" })
    expect(readFileSync(path, "utf8")).toBe(before)
  })

  test("preserves malformed ledgers and invalid existing items", () => {
    const root = scratch()
    const path = researchBacklogPath(root)
    mkdirSync(join(root, "docs"), { recursive: true })
    const invalidLedgers = [
      "{not json",
      JSON.stringify({ items: {} }),
      JSON.stringify({ items: [{ id: "missing-status" }] }),
      JSON.stringify({ items: [{ id: "bad-keys", status: "open", dedupeKeys: "not-an-array" }] }),
    ]

    for (const text of invalidLedgers) {
      writeFileSync(path, text)
      expect(() => fileResearchFinding(root, researchMarker(researchBaseFinding()))).toThrow()
      expect(readFileSync(path, "utf8")).toBe(text)
    }
  })

  test("refuses protected project roots before writing", () => {
    const root = scratch()
    const previousHome = process.env.HOME
    const previousOverride = process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
    process.env.HOME = root
    delete process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
    try {
      expect(() => fileResearchFinding(root, researchMarker(researchBaseFinding()))).toThrow(/protected root/)
      expect(existsSync(researchBacklogPath(root))).toBe(false)
    } finally {
      if (previousHome === undefined) delete process.env.HOME
      else process.env.HOME = previousHome
      if (previousOverride === undefined) delete process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
      else process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT = previousOverride
    }
  })

  test("refuses a docs symlink that escapes the project", () => {
    const root = scratch()
    const outside = scratch()
    symlinkSync(outside, join(root, "docs"), "dir")

    expect(() => fileResearchFinding(root, researchMarker(researchBaseFinding()))).toThrow(/unsafe research backlog path/)
    expect(existsSync(join(outside, "improvement-backlog.json"))).toBe(false)
  })
})
