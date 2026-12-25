import { describe, expect, test } from "bun:test"
import type { CoordinatorState } from "../../src/core/coordinator/coordinator-wait.ts"
import { mergeHolderInfo, peerWaitForSession, PEER_WAIT_STALE_MS, readPeerWait } from "../../src/core/coordinator/peer-wait.ts"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const at = (iso: string): number => Date.parse(iso)
const nowMs = at("2026-12-24T12:00:00Z")
const alive = () => true
const dead = () => false

/** One submitted lease as the CLI writes it; fields override the defaults. */
const lease = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
  status: "submitted",
  submittedAt: "2026-12-24T10:00:00Z",
  activityAt: "2026-12-24T10:00:00Z",
  session: "ses_mine",
  ...fields,
})

const state = (leases: Record<string, unknown>, mergeLock: CoordinatorState["mergeLock"] = { kind: "free" }): CoordinatorState =>
  ({ leases, mergeLock }) as CoordinatorState

const held = (holder: string): CoordinatorState["mergeLock"] => ({ kind: "held", holder })

describe("mergeHolderInfo", () => {
  test("reads the key=value holder line the CLI writes", () => {
    expect(mergeHolderInfo("slug=other branch=wt/other pid=4242 started=2026-12-24T11:00:00Z")).toEqual({
      slug: "other",
      pid: 4242,
      started: "2026-12-24T11:00:00Z",
    })
  })

  test("reads the recorded lock object the state mirror can hand back", () => {
    expect(mergeHolderInfo('{"slug":"other","startedAt":"2026-12-24T11:00:00Z"}')).toEqual({
      slug: "other",
      pid: undefined,
      started: "2026-12-24T11:00:00Z",
    })
  })

  test("unrecognized text leaves every field unknown instead of guessing", () => {
    expect(mergeHolderInfo("garbage without fields")).toEqual({ slug: undefined, pid: undefined, started: undefined })
    expect(mergeHolderInfo('{"broken": ')).toEqual({ slug: undefined, pid: undefined, started: undefined })
  })
})

describe("peerWaitForSession", () => {
  test("no submitted lease of this session is no wait", () => {
    expect(peerWaitForSession(state({ mine: lease({ status: "claimed" }) }), "ses_mine", { nowMs })).toBeUndefined()
    expect(peerWaitForSession(state({ other: lease({ session: "ses_other" }) }), "ses_mine", { nowMs })).toBeUndefined()
    expect(peerWaitForSession(state({}), "ses_mine", { nowMs })).toBeUndefined()
  })

  test("a submitted lease on a free lock still parks, with no peer to name", () => {
    expect(peerWaitForSession(state({ mine: lease() }), "ses_mine", { nowMs })).toEqual({ slug: "mine", stalled: false })
  })

  test("a peer ahead in the FIFO is named as the peer", () => {
    const wait = peerWaitForSession(state({
      ahead: lease({ submittedAt: "2026-12-24T09:00:00Z", session: "ses_ahead" }),
      mine: lease(),
    }), "ses_mine", { nowMs })
    expect(wait).toEqual({ slug: "mine", peer: "ahead", stalled: false })
  })

  test("the earliest of several submitted leases of this session is the one tracked", () => {
    const wait = peerWaitForSession(state({
      later: lease({ submittedAt: "2026-12-24T11:00:00Z" }),
      earlier: lease({ submittedAt: "2026-12-24T09:00:00Z" }),
    }), "ses_mine", { nowMs })
    expect(wait?.slug).toBe("earlier")
  })

  test("a mergeOwner address matches the same way as a session address", () => {
    const wait = peerWaitForSession(state({ mine: lease({ session: "ses_other", mergeOwner: "ses_mine" }) }), "ses_mine", { nowMs })
    expect(wait?.slug).toBe("mine")
  })

  test("a held merge with a live holder and a fresh heartbeat is not stalled", () => {
    const wait = peerWaitForSession(state(
      { mine: lease() },
      held("slug=other branch=wt/other pid=4242 started=2026-12-24T11:30:00Z"),
    ), "ses_mine", { nowMs, isPidAlive: alive })
    expect(wait).toEqual({ slug: "mine", peer: "other", stalled: false })
  })

  test("a dead holder pid is stalled even before the stale window", () => {
    const wait = peerWaitForSession(state(
      { mine: lease() },
      held("slug=other branch=wt/other pid=4242 started=2026-12-24T11:59:00Z"),
    ), "ses_mine", { nowMs, isPidAlive: dead })
    expect(wait?.stalled).toBe(true)
  })

  test("an old lock with no heartbeat since its start is stalled", () => {
    const wait = peerWaitForSession(state(
      { mine: lease(), other: lease({ session: "ses_other", activityAt: "2026-12-24T09:30:00Z" }) },
      held("slug=other branch=wt/other started=2026-12-24T10:00:00Z"),
    ), "ses_mine", { nowMs, isPidAlive: alive })
    expect(wait?.stalled).toBe(true)
  })

  test("a heartbeat stamped after the lock start keeps it alive past the stale window", () => {
    const wait = peerWaitForSession(state(
      { mine: lease(), other: lease({ session: "ses_other", activityAt: "2026-12-24T10:30:00Z" }) },
      held("slug=other branch=wt/other started=2026-12-24T10:00:00Z"),
    ), "ses_mine", { nowMs, isPidAlive: alive, staleMs: 60_000 })
    expect(wait?.heartbeatAt).toBe("2026-12-24T10:30:00Z")
    expect(wait?.stalled).toBe(false)
  })

  test("the stale window defaults to the coordinator's own reclaim window", () => {
    const wait = peerWaitForSession(state(
      { mine: lease(), other: lease({ session: "ses_other", activityAt: "2026-12-24T10:00:00Z" }) },
      held("slug=other branch=wt/other started=2026-12-24T11:00:00Z"),
    ), "ses_mine", { nowMs, isPidAlive: alive })
    expect(PEER_WAIT_STALE_MS).toBe(3_600_000)
    expect(wait?.stalled).toBe(false)
  })

  test("this session's own merge is not a peer, and a dead holder pid still reads stalled", () => {
    const live = peerWaitForSession(state({ mine: lease() }, held("slug=mine branch=wt/mine pid=1 started=2026-12-24T11:59:00Z")), "ses_mine", { nowMs, isPidAlive: alive })
    expect(live).toEqual({ slug: "mine", heartbeatAt: "2026-12-24T10:00:00Z", stalled: false })
    const gone = peerWaitForSession(state({ mine: lease() }, held("slug=mine branch=wt/mine pid=1 started=2026-12-24T11:59:00Z")), "ses_mine", { nowMs, isPidAlive: dead })
    expect(gone?.stalled).toBe(true)
  })

  test("an unknown merge lock never parks", () => {
    expect(peerWaitForSession(state({ mine: lease() }, { kind: "unknown" }), "ses_mine", { nowMs })).toBeUndefined()
  })
})

describe("readPeerWait", () => {
  test("reads the live state file and decides from it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "peer-wait-"))
    try {
      const path = join(dir, "state.json")
      writeFileSync(path, JSON.stringify({ version: 1, mergeLock: null, leases: { mine: lease() } }))
      const wait = await readPeerWait(path, "ses_mine", { nowMs })
      expect(wait).toEqual({ slug: "mine", stalled: false })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a missing state file is no wait, not an error", async () => {
    const errors: unknown[] = []
    const wait = await readPeerWait("/nonexistent/coordinator/state.json", "ses_mine", { nowMs, onError: (error) => errors.push(error) })
    expect(wait).toBeUndefined()
    expect(errors).toEqual([])
  })
})
