/**
 * Retirement guard for the queue RPC surface: clients see goal and work state only,
 * with no queue methods to keep alive.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const rpc = readFileSync(join(ROOT, "src/runtime/rpc.ts"), "utf8")

describe("the queue RPC is retired", () => {
  test("no queue methods survive in the client contract", () => {
    for (const method of ["queue", "loop"]) expect(rpc).not.toMatch(new RegExp(`\\b${method}: \\{`))
  })
})
