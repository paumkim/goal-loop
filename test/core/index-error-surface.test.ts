/**
 * Behavioral guard for the one user-facing error surface in the server plugin: the background
 * update-check notice from the bare `/loop` handler. A failed check must reach the user through
 * the plain-language formatter — raw thrown system strings (codes, host paths) never appear in a
 * notice. Driven through the handler's injectable `runUpdate` seam; no longer a source pin. Also pins that a nested headless worker's bare `/loop` stays status-only and never runs the update check.
 */
import { describe, expect, test } from "bun:test"
import { resolveConfig } from "../../src/core/foundation/config.ts"
import type { Notice } from "../../src/core/foundation/types.ts"
import { createBareLoopHandler, type BareLoopDeps } from "../../src/plugin/goal-loop/bare.ts"

describe("plugin update-check user-facing error surface", () => {
  const harness = (
    runUpdate: NonNullable<BareLoopDeps["runUpdate"]>,
    nestedHeadless = false,
    queueStatus?: BareLoopDeps["queueStatus"],
    updateMode: "auto" | "off" = "auto",
  ) => {
    const notices: Notice[] = []
    const statusCalls: string[] = []
    const { handleBareLoop, updateTimers } = createBareLoopHandler({
      ctx: { location: { directory: "/repo" } } as unknown as BareLoopDeps["ctx"],
      config: resolveConfig({ update: { mode: updateMode } }),
      probe: false,
      nestedHeadless,
      queueStatus,
      lifetime: new AbortController(),
      emit: {
        changed: () => {},
        notice: (notice) => {
          notices.push(notice)
        },
      },
      controller: { status: async (sessionID: string) => { statusCalls.push(sessionID) } } as unknown as BareLoopDeps["controller"],
      runUpdate,
    })
    // The second notice lands after a 0ms timer plus the injected check; wait bounded for it.
    const waitForNotices = async (count: number): Promise<void> => {
      for (let attempt = 0; attempt < 100 && notices.length < count; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
    }
    return { notices, statusCalls, handleBareLoop, updateTimers, waitForNotices }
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

  test("a nested headless worker's bare /loop is status-only even in auto-update mode — the update never runs", async () => {
    let updateCalls = 0
    const h = harness(async () => {
      updateCalls++
      return { code: 0, stdout: "must not run", stderr: "" }
    }, true)
    expect(await h.handleBareLoop("ses_1")).toBe("status")
    // Let any wrongly scheduled 0ms timer fire before asserting silence.
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(updateCalls).toBe(0)
    expect(h.statusCalls).toEqual(["ses_1"])
    expect(h.notices).toEqual([])
    expect(h.updateTimers.size).toBe(0)
  })

  test("a successful update check surfaces the trimmed CLI output at info level", async () => {
    const h = harness(async () => ({ code: 0, stdout: "already up to date\n", stderr: "" }))
    expect(await h.handleBareLoop("ses_1")).toBe("update")
    await h.waitForNotices(2)
    expect(h.notices).toHaveLength(2)
    expect(h.notices[1]!.level).toBe("info")
    expect(h.notices[1]!.message).toBe("already up to date")
  })

  test("bare /loop reports the running queue from the one handler both admission paths share", async () => {
    const queueCalls: string[] = []
    const h = harness(async () => ({ code: 0, stdout: "", stderr: "" }), false, (sessionID) => {
      queueCalls.push(sessionID)
      return { ok: true, reason: "2 done, 1 active, 3 queued" }
    }, "off")
    expect(await h.handleBareLoop("ses_1")).toBe("status")
    expect(h.statusCalls).toEqual(["ses_1"])
    expect(queueCalls).toEqual(["ses_1"])
    expect(h.notices).toEqual([
      { sessionID: "ses_1", kind: "loop", level: "info", title: "goal-loop", message: "Queue loop: 2 done, 1 active, 3 queued" },
    ])
  })

  test("a queue read that fails adds no notice to the bare /loop status", async () => {
    const h = harness(async () => ({ code: 0, stdout: "", stderr: "" }), false, () => ({ ok: false, reason: "no loop queue" }), "off")
    expect(await h.handleBareLoop("ses_1")).toBe("status")
    expect(h.notices).toEqual([])
  })
})
