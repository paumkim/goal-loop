/**
 * docs-qa-sync keeps the public Q&A snapshot honest: the API returns full rows
 * plus tombstones, and the site must receive one published entry per id.
 */
import { describe, expect, test } from "bun:test"
// @ts-ignore -- plain Node script, no declaration file
import { mergePages } from "../../script/docs-qa-sync.mjs"

const row = (overrides: Record<string, unknown>) => ({
  id: 1,
  question: "q",
  answer: "a",
  tags: "",
  source_page: "",
  status: "published",
  updated_epoch: 100,
  deleted_at: null,
  ...overrides,
})

describe("docs-qa-sync mergePages", () => {
  test("dedupes by id with the last row winning", () => {
    const merged = mergePages([
      row({ id: 1, answer: "old" }),
      row({ id: 1, answer: "new" }),
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0]?.answer).toBe("new")
  })

  test("drops tombstones and non-published rows", () => {
    const merged = mergePages([
      row({ id: 1 }),
      row({ id: 2, status: "draft" }),
      row({ id: 3, deleted_at: "2026-12-08 00:00:00" }),
      row({ id: 4 }),
    ])
    expect(merged.map((entry: { id: number }) => entry.id)).toEqual([1, 4])
  })

  test("sorts by id and keeps only the fields the site needs", () => {
    const merged = mergePages([row({ id: 9 }), row({ id: 2 })])
    expect(merged.map((entry: { id: number }) => entry.id)).toEqual([2, 9])
    expect(Object.keys(merged[0] ?? {}).sort()).toEqual(
      ["answer", "id", "question", "source_page", "tags", "updated_epoch"],
    )
  })
})
