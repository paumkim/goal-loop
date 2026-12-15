/**
 * Retirement guard for the goal-snapshot refresh pipeline. `src/tui.tsx` used to export
 * `refreshThenStorage`, and `src/tui/app-helpers.ts` carried the refreshers it coordinated
 * (`createStorageRefresher`, `createSessionPuller`, `createDialogNoticeRefresher`,
 * `expireEntriesAndSweepActivity`, `mirrorMissingConvergesLive`, `pullUnprovenSessions`,
 * `repullStaleSessions`). The goal HUD and the per-session snapshot cache were deleted with the
 * goal machinery; the stripped TUI polls the surviving `work` RPC method through
 * `createWorkLoopPoller`. The guard pins that the refresh chain cannot reappear while the
 * work-loop helpers stay exported.
 */
import { describe, expect, test } from "bun:test"
import * as Tui from "../../src/tui.tsx"
import * as Helpers from "../../src/tui/app-helpers.ts"

const RETIRED_REFRESHERS = [
  "createDialogNoticeRefresher",
  "createSessionPuller",
  "createStorageRefresher",
  "expireEntriesAndSweepActivity",
  "mirrorMissingConvergesLive",
  "pullUnprovenSessions",
  "repullStaleSessions",
] as const

describe("the goal-snapshot refresh pipeline is retired", () => {
  test("src/tui.tsx no longer exports the refresh chain", () => {
    expect("refreshThenStorage" in Tui).toBe(false)
  })

  test("app-helpers keeps only the work-loop factories", () => {
    const exported = Object.keys(Helpers)
    for (const name of RETIRED_REFRESHERS) expect(exported, `app-helpers exports ${name}`).not.toContain(name)
    expect(typeof Helpers.createWorkLoopPoller).toBe("function")
    expect(typeof Helpers.createToaster).toBe("function")
    expect(typeof Helpers.createTimerBookkeeping).toBe("function")
    expect(typeof Helpers.logUiError).toBe("function")
  })
})
