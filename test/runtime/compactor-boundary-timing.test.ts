/**
 * Regression for the boundary-compaction cooldown clock. The pre-read busy check is async and can
 * await host work; the cooldown must be judged when the request is made, after that check, so a slow
 * probe cannot defer a legitimate non-forced boundary compaction by another iteration. The stamping
 * of requestedAt/inFlight itself stays after all guards (pinned by compactor.test.ts).
 */
import { describe, expect, test } from "bun:test"
import { resolveConfig } from "../../src/core/config.ts"
import { AutoCompactor } from "../../src/runtime/compactor.ts"
import type { Clock } from "../../src/runtime/ports.ts"

const SID = "ses_boundary_timing"
const tokens = [{ type: "assistant", tokens: { input: 10_000, cache: { read: 255_000, write: 0 } } }]

class FakeClock implements Clock {
  t = 1_000_000
  now = () => this.t
  setTimeout = () => 0
  clearTimeout = () => {}
}

describe("boundary compaction cooldown after a slow busy probe", () => {
  test("a non-forced request after the cooldown elapsed during a busy check still lands", async () => {
    const clock = new FakeClock()
    let compacts = 0
    let probe = 0
    const compactor = new AutoCompactor({
      config: resolveConfig({ compactAtTokens: 260_000 }),
      compact: async () => { compacts += 1 },
      context: async () => tokens,
      emitter: { changed: () => {}, notice: () => {} },
      clock,
      log: { info: () => {}, warn: () => {}, error: () => {} },
      // The first request stamps at t=1_000_000. The second request's pre-read busy lookup takes
      // 130s (> 120s cooldown); the eligibility clock must be read after that await.
      isBusy: async () => {
        probe += 1
        if (probe === 3) clock.t += 130_000
        return false
      },
    })
    expect(await compactor.compactAtBoundary(SID)).toEqual({ requested: true, estimatedTokens: 265_000 })
    expect(compacts).toBe(1)
    compactor.noteCompactionEnded(SID, true)

    expect(await compactor.compactAtBoundary(SID)).toEqual({ requested: true, estimatedTokens: 265_000 })
    expect(compacts).toBe(2)
  })
})
