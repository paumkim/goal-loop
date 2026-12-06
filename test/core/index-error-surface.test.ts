/**
 * Behavioral guard for the one user-facing error surface in the server plugin: the background
 * update-check notice from the bare `/loop` handler. A failed check must reach the user through
 * the plain-language formatter — raw thrown system strings (codes, host paths) never appear in a
 * notice. Driven through the handler's injectable `runUpdate` seam; no longer a source pin.
 */
import { describe, expect, test } from "bun:test"
import { resolveConfig } from "../../src/core/foundation/config.ts"
import type { Notice } from "../../src/core/foundation/types.ts"
import { createBareLoopHandler, type BareLoopDeps } from "../../src/plugin/goal-loop/bare.ts"

describe("plugin update-check user-facing error surface", () => {
  const harness = (runUpdate: NonNullable<BareLoopDeps["runUpdate"]>) => {
    const notices: Notice[] = []
    const { handleBareLoop, updateTimers } = createBareLoopHandler({
      ctx: { location: { directory: "/repo" } } as unknown as BareLoopDeps["ctx"],
      config: resolveConfig({}),
      probe: false,
      lifetime: new AbortController(),
      emit: {
        changed: () => {},
        notice: (notice) => {
          notices.push(notice)
        },
      },
      controller: { status: async () => {} } as unknown as BareLoopDeps["controller"],
      runUpdate,
    })
    // The second notice lands after a 0ms timer plus the injected check; wait bounded for it.
    const waitForNotices = async (count: number): Promise<void> => {
      for (let attempt = 0; attempt < 100 && notices.length < count; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
    }
    return { notices, handleBareLoop, updateTimers, waitForNotices }
  }

  test("a failed update check surfaces plain language, never the raw system string", async () => {
    const h = harness(async () => {
      throw new Error("ENOENT: no such file or directory, open '/home/u/secret-path'")
    })
    expect(await h.handleBareLoop("ses_1")).toBe("update")
    expect(h.notices).toHaveLength(1)
    expect(h.notices[0]!.level).toBe("info")
    expect(h.notices[0]!.message).toContain("Checking GitHub")
    await h.waitForNotices(2)
    expect(h.notices).toHaveLength(2)
    expect(h.notices[1]!.level).toBe("warning")
    expect(h.notices[1]!.message).toBe("Could not check for updates. file or directory not found")
    expect(h.notices[1]!.message).not.toContain("ENOENT")
    expect(h.notices[1]!.message).not.toContain("secret-path")
  })

  test("a successful update check surfaces the trimmed CLI output at info level", async () => {
    const h = harness(async () => ({ code: 0, stdout: "already up to date\n", stderr: "" }))
    expect(await h.handleBareLoop("ses_1")).toBe("update")
    await h.waitForNotices(2)
    expect(h.notices).toHaveLength(2)
    expect(h.notices[1]!.level).toBe("info")
    expect(h.notices[1]!.message).toBe("already up to date")
  })
})
