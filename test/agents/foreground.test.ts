/**
 * Retirement guard for the opt-in foreground wrappers.
 *
 * `src/agents/foreground.ts` wrapped the host's `subagent`/`task` and `shell`/`bash` tools so a
 * call could run in the foreground: it waited for the child or shell exit, buffered streamed
 * assistant text and read the shell output file. The wrappers were deleted with the goal agents
 * once `/goal` became the host's native command. This pins the module's absence and that the
 * plugin entry surface exposes none of its wrapper symbols.
 */
import { describe, expect, test } from "bun:test"
import * as pluginEntry from "../../index.ts"

const retired = async (specifier: string): Promise<void> => {
  await expect(import(specifier)).rejects.toThrow()
}

describe("the foreground wrappers are retired", () => {
  test("the foreground module is gone", async () => {
    await retired("../../src/agents/foreground.ts")
  })

  test("the plugin entry exports no foreground wrapper", () => {
    const exported = Object.keys(pluginEntry)
    expect(exported).not.toContain("applyForeground")
    expect(exported).not.toContain("registerForeground")
    expect(exported).not.toContain("FOREGROUND_TIMEOUT_MS")
    expect(exported).not.toContain("MAX_FOREGROUND_OUTPUT")
  })
})
