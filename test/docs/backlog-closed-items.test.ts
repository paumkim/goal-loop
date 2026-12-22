/**
 * The archived improvement ledger (specs/archive/improvement-backlog.json) was frozen
 * when the backlog subsystem was deleted, so fix leases that landed afterwards never
 * updated its statuses. The close-closed-backlogs audit verified every open item
 * against HEAD and closed the 65 already resolved, each with closure evidence
 * (implementing commit or current-HEAD location). The decompose-open-backlog-items
 * lease (2026-12-06) then split the last two open findings — merge-next-complexity
 * and test-source-grep-pins — into lease-sized items in the live backlog
 * (docs/improvement-backlog.json), closing both parents here with decomposition
 * evidence and leaving zero open items in this frozen ledger. Both sets of
 * children then landed done with closure evidence: test-source-grep-pins in
 * src-read-test-pins-migration and merge-next-complexity in
 * merge-next-extractions (2026-12-06). This pin keeps the
 * ledger honest, and spot-checked closures must carry their evidence hashes.
 *
 * Closure protocol for any backlog item (the genuine-close standard this gate enforces):
 * close the item in the same lease as its fix, and flip status to done only after
 * (1) a red reproduction at HEAD, (2) a behavioral regression test that is red without
 * the fix and green with it, and (3) a green full gate. Record the evidence in the item
 * itself: the regression test locator and the implementing location are the durable
 * anchors, because merge-next rebases can rewrite commit hashes written before landing.
 * Honest categories matter: fixed, verified already fixed at HEAD, obsoleted by a
 * deletion, or refuted with the refuting evidence — never "fixed" without the fix.
 * Every done item below must therefore carry non-empty evidence with at least one
 * resolvable anchor (a commit that is an ancestor of HEAD, or a file that exists in
 * the tree), and no evidence may cite a commit that never landed on this history.
 * An item whose anchors have rotted (files moved or deleted since closure) is repaired
 * by appending a verified current-HEAD anchor, not by exempting it from this gate.
 */
import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const ledger = JSON.parse(readFileSync(join(ROOT, "specs/archive/improvement-backlog.json"), "utf8")) as {
  items: Array<{ id: string; status: string; evidence?: string[] }>
}

const byId = new Map(ledger.items.map((item) => [item.id, item]))
const evidenceOf = (id: string): string => (byId.get(id)?.evidence ?? []).join("\n")

const doneItems = ledger.items.filter((item) => item.status === "done")

// One rev-list spawn gives every landed commit; a short hash cited in evidence is a
// genuine anchor only as a prefix of one of these. resolveCommit distinguishes a real
// but never-landed hash (a fake closure) from a plain English word that happens to be
// hex-shaped, so only digit-bearing tokens of 8+ chars are put through rev-parse.
const ancestorHashes = new Set(
  execFileSync("git", ["rev-list", "HEAD"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean),
)
const isAncestorHash = (token: string): boolean =>
  [...ancestorHashes].some((hash) => hash.startsWith(token))
const resolveCommit = (token: string): string | null => {
  try {
    return execFileSync("git", ["rev-parse", "--verify", "--quiet", `${token}^{commit}`], {
      cwd: ROOT,
      encoding: "utf8",
    }).trim()
  } catch {
    return null
  }
}

const hashTokenPattern = /\b[0-9a-f]{7,40}\b/g
// Slash-bearing tokens cover extensionless paths such as packages/coordinator/bin/coordinator
// alongside the usual test/... and src/... files; only real files count, never directories.
const filePathPattern = /[A-Za-z0-9._/-]+\/[A-Za-z0-9._/-]+/g
const isExistingFile = (token: string): boolean => {
  // A sentence-final period is swallowed by the token pattern; it is punctuation, not a path.
  const path = token.replace(/[./]+$/, "")
  try {
    return statSync(join(ROOT, path)).isFile()
  } catch {
    return false
  }
}

const hasResolvableAnchor = (evidenceText: string): boolean => {
  if ([...evidenceText.matchAll(hashTokenPattern)].some((match) => isAncestorHash(match[0]))) return true
  return [...evidenceText.matchAll(filePathPattern)].some((match) => isExistingFile(match[0]))
}

describe("archived improvement ledger closure audit", () => {
  test("no archived findings remain open after the decomposition lease", () => {
    const open = ledger.items.filter((item) => item.status === "open").map((item) => item.id).sort()
    expect(open).toEqual([])
    expect(ledger.items.filter((item) => item.status === "done")).toHaveLength(147)
  })

  test("decomposed parents point at their lease-sized items in the live backlog", () => {
    const live = JSON.parse(readFileSync(join(ROOT, "docs/improvement-backlog.json"), "utf8")) as {
      items: Array<{ id: string; status: string; related?: string[]; evidence?: string[] }>
    }
    const liveById = new Map(live.items.map((item) => [item.id, item]))
    const expectDoneChildren = (parent: string, children: string[]) => {
      expect(byId.get(parent)?.status).toBe("done")
      for (const child of children) {
        const item = liveById.get(child)
        expect(item?.status, child).toBe("done")
        expect(item?.related).toContain(parent)
        // Closure protocol: a done child carries evidence with a resolvable anchor (an
        // existing file or a landed commit), never a bare status flip.
        const evidence = (item?.evidence ?? []).join("\n")
        expect(evidence.trim().length, child).toBeGreaterThan(0)
        expect(hasResolvableAnchor(evidence), child).toBe(true)
      }
    }
    // Landed together in merge-next-extractions, sequenced args/FIFO/preflight/
    // docs-fold/gate/land/bookkeeping with the lock/fail plumbing extracted last.
    expectDoneChildren("merge-next-complexity", [
      "merge-next-args-extract",
      "merge-next-fifo-extract",
      "merge-next-bookkeeping-extract",
      "merge-next-preflight-extract",
      "merge-next-docs-fold-extract",
      "merge-next-gate-extract",
      "merge-next-land-extract",
      "merge-next-lock-fail-extract",
    ])
    // Landed together in src-read-test-pins-migration; residual-src-read-test-pins then closed
    // the residual set in the live backlog (migrated pins behavioral or deleted, remainder formally kept).
    expectDoneChildren("test-source-grep-pins", [
      "judge-wiring-source-pins-behavioral",
      "command-separation-source-pins",
      "src-read-test-lint",
    ])
    const residual = liveById.get("residual-src-read-test-pins")
    expect(residual?.status).toBe("done")
    const residualEvidence = (residual?.evidence ?? []).join("\n")
    expect(residualEvidence.trim().length).toBeGreaterThan(0)
    expect(hasResolvableAnchor(residualEvidence)).toBe(true)
  })

  test("ids are unique and every status is open or done", () => {
    expect(new Set(ledger.items.map((item) => item.id)).size).toBe(ledger.items.length)
    for (const item of ledger.items) expect(["open", "done"]).toContain(item.status)
  })

  test("spot-checked closures carry their implementing evidence", () => {
    // A same-slug fix lease that landed without updating the archived ledger.
    expect(byId.get("branch-exists-matches-directory")?.status).toBe("done")
    expect(evidenceOf("branch-exists-matches-directory")).toContain("53344898")
    // Fixed incidentally, with no same-slug lease.
    expect(byId.get("coordinator-detection-in-worktree-root")?.status).toBe("done")
    expect(evidenceOf("coordinator-detection-in-worktree-root")).toContain("7f1f4927")
    // Obsoleted by the audit-cuts subsystem deletion.
    expect(byId.get("improvement-backlog-double-validation")?.status).toBe("done")
    expect(evidenceOf("improvement-backlog-double-validation")).toContain("c4abec39")
    // Split across three later leases (free port, signal flush, poll retry).
    expect(byId.get("e2e-random-port-and-signal-flush")?.status).toBe("done")
    expect(evidenceOf("e2e-random-port-and-signal-flush")).toContain("9d1dd2ab")
  })

  test("the disk-write audit note stays filed with resolvable evidence", () => {
    // Developer-only knowledge from the Antigravity SSD-wear audit (2026-12-16): the live
    // backlog is the on-demand note system the work belt reads, so this note must not be
    // dropped, reopened without evidence, or left without an anchor to the code it describes.
    const live = JSON.parse(readFileSync(join(ROOT, "docs/improvement-backlog.json"), "utf8")) as {
      items: Array<{ id: string; status: string; evidence?: string[] }>
    }
    const note = live.items.find((item) => item.id === "disk-write-audit-no-antigravity-pattern")
    expect(note?.status).toBe("done")
    expect(hasResolvableAnchor((note?.evidence ?? []).join("\n"))).toBe(true)
  })

  test("the research-first prompt schema item is closed with fix evidence", () => {
    // Prompt/parser alignment landed in 3d4138f3; the closeout lease marks the live item done
    // and pins the closure evidence so the finding is not reopened without an anchor.
    const live = JSON.parse(readFileSync(join(ROOT, "docs/improvement-backlog.json"), "utf8")) as {
      items: Array<{ id: string; status: string; evidence?: string[] }>
    }
    const item = live.items.find((entry) => entry.id === "research-first-prompt-schema-mismatch")
    expect(item?.status).toBe("done")
    const evidence = (item?.evidence ?? []).join("\n")
    expect(evidence).toContain("3d4138f3")
    expect(hasResolvableAnchor(evidence)).toBe(true)
  })

  test("every done item carries evidence with a resolvable anchor", () => {
    const failures = doneItems
      .filter((item) => {
        const entries = (item.evidence ?? []).filter((entry) => entry.trim().length > 0)
        return entries.length === 0 || !hasResolvableAnchor(entries.join("\n"))
      })
      .map((item) => item.id)
    expect(failures).toEqual([])
  })

  test("no done evidence cites a commit that is not an ancestor of HEAD", () => {
    const failures: string[] = []
    for (const item of doneItems) {
      const tokens = new Set([...evidenceOf(item.id).matchAll(hashTokenPattern)].map((match) => match[0]))
      for (const token of tokens) {
        // Digit-bearing 8+ tokens are hash-shaped; a digit-less word is prose, and a
        // fingerprinted fake hash with no anchor already fails the anchor test above.
        if (token.length < 8 || !/\d/.test(token)) continue
        const resolved = resolveCommit(token)
        if (resolved !== null && !ancestorHashes.has(resolved)) failures.push(`${item.id}: ${token}`)
      }
    }
    expect(failures).toEqual([])
  })
})
