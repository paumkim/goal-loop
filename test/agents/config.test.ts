/**
 * Retirement guard for the host background-config reader.
 *
 * `src/agents/config.ts` read the host's `subagent.background` / `shell.background` settings
 * (explicit keys, experimental aliases, JSONC parsing with error reporting) so the opt-in
 * foreground wrappers could activate. The goal agents and their wrappers were deleted when
 * `/goal` became the host's native command, so nothing may import the reader back. The surviving
 * foundation config is checked for the foreground opt-in keys to show the setting did not
 * quietly migrate there.
 */
import { describe, expect, test } from "bun:test"
import { resolveConfig } from "../../src/core/foundation/config.ts"

const retired = async (specifier: string): Promise<void> => {
  await expect(import(specifier)).rejects.toThrow()
}

describe("the host background config reader is retired", () => {
  test("the agents config module is gone", async () => {
    await retired("../../src/agents/config.ts")
  })

  test("the surviving plugin config carries no foreground opt-in", () => {
    const config = resolveConfig({}) as unknown as Record<string, unknown>
    expect(config).not.toHaveProperty("subagentForeground")
    expect(config).not.toHaveProperty("shellForeground")
    expect(config).not.toHaveProperty("foreground")
  })
})
