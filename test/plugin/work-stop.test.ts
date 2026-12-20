/**
 * The deterministic `stop` behind the TUI control word: disarm first, then best-effort
 * cleanup of legacy automations and the session handoff note. A failing cleanup must never
 * re-arm the loop or reject the stop.
 */
import { describe, expect, test } from "bun:test"
import { legacyAutomationApi, stopWorkSession, type LegacyAutomation } from "../../src/plugin/goal-loop/work-stop.ts"

const silentLog = { warn() {} }

const fakeWatcher = (armed: boolean) => {
  const calls: string[] = []
  return {
    calls,
    isArmed: () => armed,
    stop: () => {
      calls.push("stop")
    },
  }
}

const automationApi = (automations: readonly LegacyAutomation[]) => {
  const listed: Array<{ readonly sessionID?: string } | undefined> = []
  const deleted: string[] = []
  return {
    listed,
    deleted,
    list: async (input?: { readonly sessionID?: string }) => {
      listed.push(input)
      // The host filters by session; the fake keeps that contract so a cross-session leftover is never seen.
      return automations.filter((automation) => input?.sessionID === undefined || automation.sessionID === input.sessionID)
    },
    delete: async (input: { readonly automationID: string }) => {
      deleted.push(input.automationID)
    },
  }
}

describe("stopWorkSession", () => {
  test("disarms, forgets the probe and removes this session's handoff in its project directory", async () => {
    const watcher = fakeWatcher(true)
    const forgotten: string[] = []
    const removed: Array<[string, string]> = []
    const stopResult = await stopWorkSession(
      {
        watcher,
        forgetProbe: (sessionID) => forgotten.push(sessionID),
        projectDirectory: async () => "/project",
        removeHandoff: async (directory, sessionID) => {
          removed.push([directory, sessionID])
        },
        log: silentLog,
      },
      "ses_1",
    )
    expect(stopResult).toEqual({ stopped: true })
    expect(watcher.calls).toEqual(["stop"])
    expect(forgotten).toEqual(["ses_1"])
    expect(removed).toEqual([["/project", "ses_1"]])
  })

  test("awaits an asynchronous durable watcher stop while preserving legacy cleanup", async () => {
    const watcher = fakeWatcher(true)
    let release!: () => void
    const durableStop = new Promise<void>((resolve) => {
      release = resolve
    })
    watcher.stop = () => {
      watcher.calls.push("stop")
      return durableStop
    }
    const removed: string[] = []
    const pending = stopWorkSession(
      {
        watcher,
        forgetProbe: () => {},
        projectDirectory: async () => "/project",
        removeHandoff: async (_directory, sessionID) => {
          removed.push(sessionID)
        },
        log: silentLog,
      },
      "ses_1",
    )
    let resolved = false
    void pending.then(() => {
      resolved = true
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(removed).toEqual(["ses_1"])
    expect(resolved).toBe(false)
    release()
    await expect(pending).resolves.toEqual({ stopped: true })
    expect(resolved).toBe(true)
  })

  test("bounds a wedged durable stop and warns without rejecting", async () => {
    const warnings: string[] = []
    const stopResult = await stopWorkSession(
      {
        watcher: {
          isArmed: () => true,
          stop: () => new Promise<void>(() => {}),
        },
        forgetProbe: () => {},
        projectDirectory: async () => "/project",
        removeHandoff: async () => {},
        log: { warn: (message) => warnings.push(message) },
        stopTimeoutMs: 20,
      },
      "ses_1",
    )
    expect(stopResult).toEqual({ stopped: true })
    expect(warnings).toEqual(["goal work-loop stop: durable arm removal failed"])
  })

  test("an unarmed session still gets the cleanup, and reports stopped false", async () => {
    const watcher = fakeWatcher(false)
    const removed: string[] = []
    const stopResult = await stopWorkSession(
      {
        watcher,
        forgetProbe: () => {},
        projectDirectory: async () => "/project",
        removeHandoff: async (_directory, sessionID) => {
          removed.push(sessionID)
        },
        log: silentLog,
      },
      "ses_1",
    )
    expect(stopResult).toEqual({ stopped: false })
    expect(watcher.calls).toEqual(["stop"])
    expect(removed).toEqual(["ses_1"])
  })

  test("deletes only legacy Work Loop automations for the session", async () => {
    const watcher = fakeWatcher(true)
    const automations = automationApi([
      { id: "auto_work", name: "Work Loop", sessionID: "ses_1" },
      { id: "auto_other", name: "Nightly", sessionID: "ses_1" },
      { id: "auto_other_session", name: "Work Loop", sessionID: "ses_2" },
    ])
    await stopWorkSession(
      {
        watcher,
        forgetProbe: () => {},
        projectDirectory: async () => "/project",
        automations,
        removeHandoff: async () => {},
        log: silentLog,
      },
      "ses_1",
    )
    expect(automations.listed).toEqual([{ sessionID: "ses_1" }])
    expect(automations.deleted).toEqual(["auto_work"])
  })

  test("every cleanup failure is logged and the stop still resolves", async () => {
    const warnings: Array<{ message: string; extra?: Record<string, unknown> }> = []
    const log = {
      warn(message: string, extra?: Record<string, unknown>) {
        warnings.push({ message, extra })
      },
    }
    const watcher = fakeWatcher(true)
    const stopResult = await stopWorkSession(
      {
        watcher,
        forgetProbe: () => {},
        projectDirectory: async () => {
          throw new Error("session gone")
        },
        automations: {
          list: async () => {
            throw new Error("automation list down")
          },
          delete: async () => {},
        },
        removeHandoff: async () => {
          throw new Error("handoff locked")
        },
        log,
      },
      "ses_1",
    )
    expect(stopResult).toEqual({ stopped: true })
    expect(watcher.calls).toEqual(["stop"])
    expect(warnings.map((warning) => warning.message)).toEqual([
      "goal work-loop stop: legacy automation list failed",
      "goal work-loop stop: handoff note delete failed",
    ])
    expect(warnings[0]?.extra).toEqual({ sessionID: "ses_1", error: "automation list down" })
  })

  test("a failing automation delete is logged and the remaining cleanup still runs", async () => {
    const warnings: string[] = []
    const removed: string[] = []
    await stopWorkSession(
      {
        watcher: fakeWatcher(true),
        forgetProbe: () => {},
        projectDirectory: async () => "/project",
        automations: {
          list: async () => [
            { id: "auto_1", name: "Work Loop" },
            { id: "auto_2", name: "Work Loop" },
          ],
          delete: async (input) => {
            if (input.automationID === "auto_1") throw new Error("delete refused")
          },
        },
        removeHandoff: async (_directory, sessionID) => {
          removed.push(sessionID)
        },
        log: { warn: (message) => warnings.push(message) },
      },
      "ses_1",
    )
    expect(warnings).toEqual(["goal work-loop stop: legacy automation delete failed"])
    expect(removed).toEqual(["ses_1"])
  })

  test("a throwing logger cannot turn cleanup into a rejection", async () => {
    await expect(
      stopWorkSession(
        {
          watcher: fakeWatcher(true),
          forgetProbe: () => {},
          projectDirectory: async () => {
            throw new Error("session gone")
          },
          removeHandoff: async () => {},
          log: {
            warn() {
              throw new Error("logger broken")
            },
          },
        },
        "ses_1",
      ),
    ).resolves.toEqual({ stopped: true })
  })
})

describe("legacyAutomationApi", () => {
  test("reads a complete automation surface and ignores an absent or partial one", () => {
    const automation = { list: async () => [], delete: async () => {} }
    expect(legacyAutomationApi({ automation })).toBe(automation)
    expect(legacyAutomationApi({})).toBeUndefined()
    expect(legacyAutomationApi({ automation: { list: async () => [] } })).toBeUndefined()
    expect(legacyAutomationApi(undefined)).toBeUndefined()
  })
})
