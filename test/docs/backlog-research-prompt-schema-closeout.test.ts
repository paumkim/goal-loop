import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

describe("research backlog closeout", () => {
  test("research-first-prompt-schema-mismatch is marked done with fix evidence", () => {
    const backlog = JSON.parse(
      readFileSync(join(import.meta.dir, "../../docs/improvement-backlog.json"), "utf8"),
    ) as { items: Array<{ id?: string; status?: string; evidence?: string[] }> }
    const item = backlog.items.find((x) => x.id === "research-first-prompt-schema-mismatch")
    expect(item).toBeDefined()
    expect(item?.status).toBe("done")
    expect((item?.evidence ?? []).some((e) => e.includes("3d4138f3"))).toBe(true)
  })
})
