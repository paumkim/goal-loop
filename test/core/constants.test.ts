import { existsSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "bun:test"

// The boundary-compaction constants module is retired: BOUNDARY_MIN_TOKENS, BOUNDARY_DROP_FACTOR
// and COMPACT_COOLDOWN_MS tuned machinery (controller evidence checks, compactor cooldown) that
// no longer exists — the compactor only reports host compaction outcomes and records.ts notes
// there is no estimator on the port. Leftover exports would read as live policy knobs (the same
// reason COMPACT_MISS_RETRY was retired in dead-export-leftovers), so the module itself is gone.
describe("retired boundary-compaction constants module", () => {
  test("src/core/foundation/constants.ts does not exist and cannot be imported", async () => {
    expect(existsSync(join(import.meta.dir, "../../src/core/foundation/constants.ts"))).toBe(false)
    await expect(import("../../src/core/foundation/constants.ts")).rejects.toThrow()
  })
})
