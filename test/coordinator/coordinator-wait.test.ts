import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  claimedSlugFromClaimOutput,
  coordinatorMainRepoFromStatePath,
  fifoHead,
  isMergeObligation,
  isMergeTurn,
  isMergeTurnWakeText,
  isStandbyRecord,
  isSupersededMergeWake,
  mergeObligationKey,
  mergeObligationSessionFromKey,
  mergeObligationSlugFromKey,
  mergeOwnerAddress,
  mergeTurnWakeText,
  mergeWakeAddress,
  MERGE_OBLIGATION_PREFIX,
  obligationNotifiedAt,
  readCoordinatorState,
  STANDBY_PREFIX,
  standbyKey,
  standbySessionFromKey,
  standbySlugFromKey,
  withStandbyActivity,
  type CoordinatorState,
} from "../../src/core/coordinator/coordinator-wait.ts"
import type { BackgroundPort } from "../../src/runtime/ports.ts"

/** Local negation pinning the caller side of the isMergeTurn predicate. */
const needsStandbyAtCaller = (value: CoordinatorState | undefined, slug: string): boolean => !value || !isMergeTurn(value, slug)

const state = (overrides: Partial<CoordinatorState> = {}): CoordinatorState => ({
  leases: {
    earlier: { status: "submitted", submittedAt: "2026-11-25T10:00:00Z" },
    later: { status: "submitted", submittedAt: "2026-11-25T11:00:00Z" },
    working: { status: "claimed", submittedAt: "2026-11-25T09:00:00Z" },
  },
  mergeLock: null,
  ...overrides,
})

describe("coordinator standby", () => {
  test("standby records are keyed by session and slug and validated on read", () => {
    expect(standbyKey("ses_parent", "my-slug")).toBe(`${STANDBY_PREFIX}ses_parent/my-slug`)
    expect(isStandbyRecord({ slug: "my-slug", address: "ses_parent", at: 1 })).toBe(true)
    expect(isStandbyRecord({ slug: "", address: "ses_parent", at: 1 })).toBe(false)
    expect(isStandbyRecord({ slug: "my-slug", address: "ses_parent" })).toBe(false)
    // A non-finite stamp is corrupt like a bad notifiedAt: it must not count the session parked
    // forever or promote into an obligation carrying a poisoned `at`.
    expect(isStandbyRecord({ slug: "my-slug", address: "ses_parent", at: NaN })).toBe(false)
    expect(isStandbyRecord({ slug: "my-slug", address: "ses_parent", at: Infinity })).toBe(false)
    expect(isStandbyRecord({ slug: "my-slug", address: "ses_parent", at: -Infinity })).toBe(false)
    expect(isStandbyRecord(null)).toBe(false)
  })

  test("a standby key round-trips the session and a hyphenated slug", () => {
    const key = standbyKey("ses_parent", "coordinator-heartbeat-merge-nudge")
    expect(key).toBe(`${STANDBY_PREFIX}ses_parent/coordinator-heartbeat-merge-nudge`)
    expect(standbySessionFromKey(key)).toBe("ses_parent")
    expect(standbySlugFromKey(key)).toBe("coordinator-heartbeat-merge-nudge")
    expect(standbySessionFromKey(standbyKey("ses_parent", "second-lease"))).toBe("ses_parent")
  })

  test("a legacy standby key yields the whole session id and no slug", () => {
    const key = `${STANDBY_PREFIX}ses_parent`
    expect(standbySessionFromKey(key)).toBe("ses_parent")
    expect(standbySlugFromKey(key)).toBeUndefined()
    expect(standbySessionFromKey(`${STANDBY_PREFIX}`)).toBeUndefined()
    expect(standbySessionFromKey("unrelated/key")).toBeUndefined()
  })

  test("a merge obligation is keyed separately and validated without a delivery stamp", () => {
    const key = mergeObligationKey("ses_parent", "wake-recovery-slug")
    expect(key).toBe(`${MERGE_OBLIGATION_PREFIX}ses_parent/wake-recovery-slug`)
    expect(mergeObligationSessionFromKey(key)).toBe("ses_parent")
    expect(mergeObligationSlugFromKey(key)).toBe("wake-recovery-slug")
    expect(mergeObligationSessionFromKey(standbyKey("ses_parent", "wake-recovery-slug"))).toBeUndefined()
    const record = { slug: "wake-recovery-slug", address: "ses_parent", at: 1 }
    expect(isMergeObligation(record)).toBe(true)
    expect(obligationNotifiedAt(record)).toBe(0)
    expect(obligationNotifiedAt({ ...record, notifiedAt: 42 })).toBe(42)
    expect(isMergeObligation({ ...record, notifiedAt: "soon" })).toBe(false)
    expect(isMergeObligation({ ...record, at: Infinity, notifiedAt: 42 })).toBe(false)
    expect(isMergeObligation({ slug: "", address: "ses_parent", at: 1 })).toBe(false)
  })

  test("recovery wakes only a registered real ses session id", () => {
    expect(mergeWakeAddress({ session: "ses_worker" })).toBe("ses_worker")
    expect(mergeWakeAddress({ session: "ses_worker", agent: "build" })).toBe("ses_worker")
    expect(mergeWakeAddress({ agent: "ses_parent" })).toBe("ses_parent")
    expect(mergeWakeAddress({ session: "build", agent: "build" })).toBeUndefined()
    expect(mergeWakeAddress({ session: "ses_parent:123", agent: "ses_parent" })).toBe("ses_parent")
    expect(mergeWakeAddress({ agent: "ses_parent:123" })).toBeUndefined()
    expect(mergeWakeAddress({ agent: "" })).toBeUndefined()
    expect(mergeWakeAddress({ agent: "bad id" })).toBeUndefined()
    expect(mergeWakeAddress({ agent: "build" })).toBeUndefined()
    expect(mergeWakeAddress({ agent: 42 })).toBeUndefined()
    expect(mergeWakeAddress(undefined)).toBeUndefined()
  })

  test("an explicit merge owner wins, and only a real ses id supersedes an old wake address", () => {
    // A recorded owner is the merge-turn target even when the lease still names the old session.
    expect(mergeOwnerAddress({ session: "ses_old", mergeOwner: "ses_new" })).toBe("ses_new")
    expect(mergeOwnerAddress({ mergeOwner: "build" })).toBeUndefined()
    expect(mergeOwnerAddress({ mergeOwner: 42 })).toBeUndefined()
    expect(mergeOwnerAddress({ mergeOwner: "" })).toBeUndefined()
    expect(mergeOwnerAddress({ session: "ses_old" })).toBeUndefined()
    expect(mergeOwnerAddress(undefined)).toBeUndefined()
    // Supersession needs a usable owner that differs from the record's address.
    expect(isSupersededMergeWake("ses_old", { mergeOwner: "ses_new" })).toBe(true)
    expect(isSupersededMergeWake("ses_new", { mergeOwner: "ses_new" })).toBe(false)
    // Missing or stale owner: fall back to the previous behavior, never suppress silently.
    expect(isSupersededMergeWake("ses_old", { session: "ses_old" })).toBe(false)
    expect(isSupersededMergeWake("ses_old", { mergeOwner: "build" })).toBe(false)
    expect(isSupersededMergeWake("ses_old", undefined)).toBe(false)
  })

  test("the FIFO head is the oldest submitted lease, not the oldest claim", () => {
    expect(fifoHead(state())).toBe("earlier")
    expect(fifoHead(state({ leases: { working: { status: "claimed", createdAt: "2020-01-01T00:00:00Z" } } }))).toBeUndefined()
    expect(
      fifoHead(
        state({
          leases: {
            fallback: { status: "submitted", createdAt: "2020-01-01T00:00:00Z" },
            stamped: { status: "submitted", submittedAt: "2021-01-01T00:00:00Z" },
          },
        }),
      ),
    ).toBe("fallback")
  })

  test("equal submit stamps keep JSON order so the wake picks the CLI's head", () => {
    // merge-next's FIFO guard uses jq's stable sort_by(submittedAt); the standby wake must pick the
    // same lease when two submissions share a stamp, or it wakes an agent that cannot land yet.
    const tied = {
      leases: {
        first: { status: "submitted", submittedAt: "2026-11-26T00:00:00Z" },
        second: { status: "submitted", submittedAt: "2026-11-26T00:00:00Z" },
      },
      mergeLock: null,
    }
    expect(fifoHead(tied)).toBe("first")
    expect(isMergeTurn(tied, "first")).toBe(true)
    expect(isMergeTurn(tied, "second")).toBe(false)
    expect(needsStandbyAtCaller(tied, "second")).toBe(true)
  })

  test("only the head lease is its own merge turn", () => {
    expect(isMergeTurn(state(), "earlier")).toBe(true)
    expect(isMergeTurn(state(), "later")).toBe(false)
    expect(isMergeTurn(state(), "working")).toBe(false)
    expect(isMergeTurn(state(), "missing")).toBe(false)
    // Busy gate: a live merge lock suppresses the wake entirely, so the parked session gets no
    // instruction to re-check or poll and simply stays parked until the gate is free again.
    expect(isMergeTurn(state({ mergeLock: { holder: "other" } }), "earlier")).toBe(false)
  })

  test("a lease already at the merge head needs no standby wake", () => {
    // Nothing is ahead of the head, so the live submitter lands it in its current turn and no
    // generic merge-turn message is generated. A lease that must wait still parks.
    expect(needsStandbyAtCaller(state(), "earlier")).toBe(false)
    expect(needsStandbyAtCaller(state(), "later")).toBe(true)
    expect(needsStandbyAtCaller(state({ mergeLock: { holder: "other" } }), "earlier")).toBe(true)
    expect(needsStandbyAtCaller(state({ leases: { earlier: { status: "done" } } }), "earlier")).toBe(true)
    // An unreadable state fails closed: never leave a submitted lease unattended.
    expect(needsStandbyAtCaller(undefined, "earlier")).toBe(true)
  })

  test("a lease that is no longer submitted or has no state is not a turn", () => {
    expect(isMergeTurn(state({ leases: { earlier: { status: "done" } } }), "earlier")).toBe(false)
    expect(isMergeTurn(state({ leases: {} }), "earlier")).toBe(false)
    expect(isMergeTurn({}, "earlier")).toBe(false)
  })

  test("a live merge lock defers the wake until it clears", () => {
    expect(isMergeTurn(state({ mergeLock: { holder: "other" } }), "earlier")).toBe(false)
    expect(isMergeTurn(state({ mergeLock: null }), "earlier")).toBe(true)
  })

  test("a successful coordinator claim output is recognized for automatic session registration", () => {
    expect(claimedSlugFromClaimOutput({ output: "claimed wt/auto-lease worktree worktree/wt-auto-lease\n" })).toBe("auto-lease")
    expect(
      claimedSlugFromClaimOutput({ content: [{ type: "text", text: "prelude\nclaimed wt/my-slug worktree worktree/wt-my-slug" }] }),
    ).toBe("my-slug")
    expect(claimedSlugFromClaimOutput({ output: "error: lease for wt/other already exists" })).toBeUndefined()
    expect(claimedSlugFromClaimOutput({ output: "discuss how to claim wt/other later" })).toBeUndefined()
    expect(claimedSlugFromClaimOutput(undefined)).toBeUndefined()
  })

  test("a revoked content carrier reads as no output instead of throwing", () => {
    const handle = Proxy.revocable([], {})
    handle.revoke()
    expect(claimedSlugFromClaimOutput({ content: handle.proxy })).toBeUndefined()
  })

  test("a parked session counts as active work, so the evaluator defers instead of calling it stale", async () => {
    const real: BackgroundPort = {
      busy: async (id) => ({ subagents: id === "ses_busy" ? 2 : 0, shells: 1 }),
    }
    const parked = new Set(["ses_waiting"])
    const wrapped = withStandbyActivity(real, (id) => parked.has(id))
    expect(await wrapped.busy("ses_waiting")).toEqual({ subagents: 1, shells: 1 })
    expect(await wrapped.busy("ses_other")).toEqual({ subagents: 0, shells: 1 })
    // The wrapper delegates to the real port and only adds one virtual worker when parked; it never
    // replaces the underlying work with a constant. Non-parked work passes through byte-for-byte.
    expect(await wrapped.busy("ses_busy")).toEqual({ subagents: 2, shells: 1 })
    parked.add("ses_busy")
    expect(await wrapped.busy("ses_busy")).toEqual({ subagents: 3, shells: 1 })
    parked.delete("ses_waiting")
    expect(await wrapped.busy("ses_waiting")).toEqual({ subagents: 0, shells: 1 })
  })

  test("an unknown standby answer rejects the busy check instead of reading as idle", async () => {
    const real: BackgroundPort = { busy: async () => ({ subagents: 0, shells: 0 }) }
    const wrapped = withStandbyActivity(real, () => undefined)
    await expect(wrapped.busy("ses_x")).rejects.toThrow("standby state unknown")
  })

  test("the merge wake is a one-shot directive that names the lease", () => {
    const wake = mergeTurnWakeText("lease-a", "packages/coordinator/bin/coordinator")
    expect(wake).toContain("goal-loop: it is your merge turn for lease lease-a")
    expect(wake).toContain("Merge now — no pre-checks")
    expect(wake).toContain("as your first and only action")
    expect(wake).toContain("`packages/coordinator/bin/coordinator merge-next --wait --target lease-a`")
    expect(wake).toContain("do not check git branch, status, spec or merge-status first")
    expect(isMergeTurnWakeText(wake)).toBe(true)
    expect(isMergeTurnWakeText("[Agent Message]\nFrom: ses_a\n\nthe body")).toBe(false)
    expect(mergeTurnWakeText("lease-b")).toContain("merge-next --wait --target lease-b")
  })

  test("the merge wake names the lease's own main repo when given, and stays generic without one", () => {
    const wake = mergeTurnWakeText("lease-a", "/repo/packages/coordinator/bin/coordinator", "/repo")
    expect(wake).toContain("from the main repo at `/repo` as your first and only action")
    // Without a main repo the wording is unchanged — direct unit constructions keep the old text.
    expect(mergeTurnWakeText("lease-a", "coordinator")).toContain("`coordinator merge-next --wait --target lease-a` from the main repo as your first and only action")
    // The state-path helper recovers the owning checkout for both layouts, and only those.
    expect(coordinatorMainRepoFromStatePath("/repo/.goal-loop/coordinator/state.json")).toBe("/repo")
    expect(coordinatorMainRepoFromStatePath("/repo/.term/coordinator/state.json")).toBe("/repo")
    expect(coordinatorMainRepoFromStatePath("/repo/state.json")).toBeUndefined()
    expect(coordinatorMainRepoFromStatePath("state.json")).toBeUndefined()
  })

  test("unreadable or malformed coordinator state never yields a turn", async () => {
    const dir = await mkdtemp(join(tmpdir(), "coordinator-wait-"))
    try {
      const path = join(dir, "state.json")
      expect(await readCoordinatorState(path)).toBeUndefined()
      await writeFile(path, "not json")
      expect(await readCoordinatorState(path)).toBeUndefined()
      await writeFile(path, JSON.stringify({ leases: [], mergeLock: null }))
      expect(await readCoordinatorState(path)).toBeUndefined()
      await writeFile(path, JSON.stringify(state()))
      expect(isMergeTurn((await readCoordinatorState(path))!, "earlier")).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("a non-missing coordinator state read failure is reported through onError; a missing file stays silent", async () => {
    // Malformed JSON and an unreadable state file (a directory where the file belongs fails with
    // EISDIR, not ENOENT) both fold to "no turn yet" — but must leave a trace, or a parked session
    // is never woken for its merge turn and nobody learns why.
    const dir = await mkdtemp(join(tmpdir(), "coordinator-wait-"))
    try {
      const path = join(dir, "state.json")
      const reported: unknown[] = []
      const onError = (error: unknown) => {
        reported.push(error)
      }
      expect(await readCoordinatorState(path, onError)).toBeUndefined()
      expect(reported).toEqual([])

      await writeFile(path, "not json")
      expect(await readCoordinatorState(path, onError)).toBeUndefined()
      expect(reported).toHaveLength(1)
      expect(String(reported[0])).toContain("SyntaxError")

      await rm(path)
      await mkdir(path)
      expect(await readCoordinatorState(path, onError)).toBeUndefined()
      expect(reported).toHaveLength(2)
      expect(String(reported[1])).toContain("EISDIR")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("shape-invalid coordinator state is reported through onError and never yields a turn", async () => {
    // Parsed JSON can be well-formed yet unusable: a non-object root or a non-object `leases` used to
    // fold silently to "no turn yet", unlike malformed JSON — a parked session would never learn why
    // its merge turn never came. The shape failure now leaves the same trace, still fail-closed.
    const dir = await mkdtemp(join(tmpdir(), "coordinator-wait-"))
    try {
      const path = join(dir, "state.json")
      const reported: unknown[] = []
      const onError = (error: unknown) => {
        reported.push(error)
      }
      for (const [content, detail] of [
        [JSON.stringify([1, 2]), "root is not an object"],
        [JSON.stringify("state"), "root is not an object"],
        [JSON.stringify(null), "root is not an object"],
        [JSON.stringify({ leases: [], mergeLock: null }), "leases is not an object"],
        [JSON.stringify({ leases: null, mergeLock: null }), "leases is not an object"],
        [JSON.stringify({ leases: "mine", mergeLock: null }), "leases is not an object"],
      ] as const) {
        await writeFile(path, content)
        expect(await readCoordinatorState(path, onError)).toBeUndefined()
        expect(String(reported.at(-1))).toContain("coordinator state has invalid shape")
        expect(String(reported.at(-1))).toContain(detail)
      }
      expect(reported).toHaveLength(6)

      // The shared isRecord guard replaces the inline Array.isArray checks: an array lease entry
      // and an array mergeLock are still reported, never read as valid records, and the file is
      // kept rather than rejected whole.
      await writeFile(path, JSON.stringify({ leases: { earlier: [] }, mergeLock: [] }))
      expect(await readCoordinatorState(path, onError)).toBeDefined()
      expect(reported).toHaveLength(8)
      expect(reported.some((error) => String(error).includes("1 lease record(s) are invalid"))).toBe(true)
      expect(String(reported.at(-1))).toContain("mergeLock is not an object or string")

      // A throwing hook cannot break the read path on a shape failure either.
      await writeFile(path, JSON.stringify({ leases: [], mergeLock: null }))
      expect(
        await readCoordinatorState(path, () => {
          throw new Error("hook failed")
        }),
      ).toBeUndefined()

      // A valid state file reports nothing.
      reported.length = 0
      await writeFile(path, JSON.stringify(state()))
      expect(isMergeTurn((await readCoordinatorState(path, onError))!, "earlier")).toBe(true)
      expect(reported).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("an unreadable on-disk merge-lock holder is reported and fails closed (no state, no wake)", async () => {
    // An unreadable holder is unknown, not "no merge running": folding it to mergeLock null
    // would wake the FIFO head into a running merge. Like an unreadable state file: no state.
    const dir = await mkdtemp(join(tmpdir(), "coordinator-wait-"))
    try {
      const path = join(dir, "state.json")
      await writeFile(path, JSON.stringify(state()))
      await mkdir(join(dir, ".merge-lock", "holder"), { recursive: true })
      const reported: unknown[] = []
      expect(await readCoordinatorState(path, (error) => reported.push(error))).toBeUndefined()
      expect(reported).toHaveLength(1)
      expect(String(reported[0])).toContain("EISDIR")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("a throwing onError hook does not break a failed coordinator state read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "coordinator-wait-"))
    try {
      const path = join(dir, "state.json")
      await writeFile(path, "not json")
      expect(
        await readCoordinatorState(path, () => {
          throw new Error("hook failed")
        }),
      ).toBeUndefined()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("a live on-disk merge lock defers the merge turn even when state.json mergeLock is null", async () => {
    const dir = await mkdtemp(join(tmpdir(), "coordinator-wait-"))
    try {
      const path = join(dir, "state.json")
      await writeFile(path, JSON.stringify(state()))
      // No on-disk lock: the submitted FIFO head is the merge turn.
      expect(isMergeTurn((await readCoordinatorState(path))!, "earlier")).toBe(true)

      // `merge-next` acquires `.merge-lock` before mirroring `mergeLock` into state.json; `merge-status` reads
      // that on-disk holder. A null `mergeLock` field must not let a merge-turn wake fire while a merge runs.
      await mkdir(join(dir, ".merge-lock"), { recursive: true })
      await writeFile(join(dir, ".merge-lock", "holder"), "slug=other branch=wt/other pid=123 started=2026-11-29T10:00:00Z\n")
      const locked = (await readCoordinatorState(path))!
      expect(locked.mergeLock).toBeTruthy()
      expect(isMergeTurn(locked, "earlier")).toBe(false)

      // Clearing the on-disk holder releases the gate again.
      await writeFile(join(dir, ".merge-lock", "holder"), "\n")
      expect(isMergeTurn((await readCoordinatorState(path))!, "earlier")).toBe(true)

      // Legacy `.merge-lock-file` holder records count too when no lock dir holder exists.
      await rm(join(dir, ".merge-lock"), { recursive: true, force: true })
      await writeFile(join(dir, ".merge-lock-file"), "slug=other branch=wt/other pid=123 started=2026-11-29T10:00:00Z\n")
      expect(isMergeTurn((await readCoordinatorState(path))!, "earlier")).toBe(false)

      // An empty `.merge-lock-file` (created for flock with no merge) does not block.
      await writeFile(join(dir, ".merge-lock-file"), "")
      expect(isMergeTurn((await readCoordinatorState(path))!, "earlier")).toBe(true)

      // A recorded `mergeLock` in state.json still wins.
      await writeFile(path, JSON.stringify({ ...state(), mergeLock: { slug: "other" } }))
      expect(isMergeTurn((await readCoordinatorState(path))!, "earlier")).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("shape-invalid lease entries and mergeLock trace once per read; valid siblings and fail-closed stay unchanged", async () => {
    // The root/`leases` checks trace a wholly wrong-shaped file, but a lease entry that is not a
    // record — or whose FIFO fields are present but non-string — used to filter/mis-sort silently in
    // `fifoHead`, and a numeric/boolean/array `mergeLock` deferred the wake forever with no trace.
    const dir = await mkdtemp(join(tmpdir(), "coordinator-wait-"))
    try {
      const path = join(dir, "state.json")
      const reported: unknown[] = []
      const onError = (error: unknown) => {
        reported.push(error)
      }
      await writeFile(path, JSON.stringify({
        leases: {
          earlier: { status: "submitted", submittedAt: "2026-11-25T10:00:00Z" },
          junk: "not-a-lease",
          numeric: 42,
          badStatus: { status: 42 },
          badStamp: { status: "submitted", submittedAt: 7 },
        },
        mergeLock: null,
      }))
      const read = (await readCoordinatorState(path, onError))!
      expect(reported).toHaveLength(1)
      expect(String(reported[0])).toContain("4 lease record(s) are invalid")
      // Salvage behavior is unchanged: the valid submitted head is still the turn.
      expect(isMergeTurn(read, "earlier")).toBe(true)

      // A wrong-typed recorded lock traces but still fails closed (no wake while it stands).
      reported.length = 0
      await writeFile(path, JSON.stringify({ ...state(), mergeLock: 42 }))
      const locked = (await readCoordinatorState(path, onError))!
      expect(reported).toHaveLength(1)
      expect(String(reported[0])).toContain("mergeLock is not an object or string")
      expect(isMergeTurn(locked, "earlier")).toBe(false)

      // Legal lock shapes (legacy string slug, holder object) report nothing.
      reported.length = 0
      await writeFile(path, JSON.stringify({ ...state(), mergeLock: "other" }))
      expect(isMergeTurn((await readCoordinatorState(path, onError))!, "earlier")).toBe(false)
      expect(reported).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
