/**
 * backlog-harvest upserts classified TODO markers into the live ledger.
 * Dry-run and dedupe are the safety contract: existing items are never reopened or
 * overwritten, and a marker that only moved lines must not duplicate.
 */
import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  candidateToItem,
  loadLedger,
  saveLedger,
  upsertItems,
  type BacklogLedger,
} from "../../script/diag/backlog-harvest.ts"
import { classifyTodoCandidates, type TodoCandidate } from "../../src/core/telemetry/todo-candidates.ts"

const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "goal-backlog-"))
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
  return dir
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
})

describe("ledger self-exclusion", () => {
  test("the live ledger is excluded from marker triage so its own payloads never feed back", () => {
    const result = classifyTodoCandidates([
      { path: "docs/improvement-backlog.json", text: '"finding": "TODO: narrow the timeout before release"' },
    ])
    expect(result.candidates).toEqual([])
  })
})
