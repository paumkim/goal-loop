/**
 * Retirement guard for the host wiring: setup no longer builds a queue loop or its
 * bare-handler timers, so the queue cannot be started behind the agent's back.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

describe("the queue loop is unwired", () => {
  test("setup and the hooks carry no queue-loop entry points", () => {
    const src = [read("src/plugin/setup.ts"), read("src/plugin/host-hooks.ts"), read("src/plugin/commands/shared.ts")].join("\n")
    for (const token of ["startQueueLoop", "stopQueueLoop", "queueStatus", "handleBareLoop"]) expect(src).not.toContain(token)
  })
})
