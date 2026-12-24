/**
 * RPC-surface doc parity.
 *
 * docs/runtime.html is the page that documents the RPC and TUI surface. Its RPC sentence
 * names the contract in one machine-readable form, so this suite pins the named set to the
 * real one: `GoalRpc` (src/runtime/rpc.ts) is the single source, and a method or event
 * added, renamed or retired there must be reflected on the page. The `stop` method was
 * once shipped and omitted, so the page promised a work-only contract while the TUI
 * already called `stop` to disarm the loop.
 *
 * The section is read between `id="rpc"` and the next `<section`, tags are stripped (a
 * reader sees the words, not the markup), and both lists are compared as sets. A sentence
 * that stops parsing fails the vacuity guard instead of passing silently.
 *
 * docs/core.html carries the file-reference card for `rpc.ts`; it drifted the same way
 * (the `stop` method was omitted), so its card is pinned to the same source.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { GoalRpc } from "../../src/runtime/rpc.ts"

const ROOT = join(import.meta.dir, "..", "..")
const runtimeHtml = readFileSync(join(ROOT, "docs", "runtime.html"), "utf8")
const coreHtml = readFileSync(join(ROOT, "docs", "core.html"), "utf8")

/** The RPC section as a reader sees it: between `id="rpc"` and the next section, tags removed. */
const rpcSectionText = (): string => {
  const start = runtimeHtml.indexOf('id="rpc"')
  expect(start).toBeGreaterThanOrEqual(0)
  const end = runtimeHtml.indexOf("<section", start + 1)
  const section = end === -1 ? runtimeHtml.slice(start) : runtimeHtml.slice(start, end)
  // Tags removed without a space (a `<code>` around one word must not split it from its
  // comma), then whitespace collapsed so the sentence reads as it does in the browser.
  return section.replace(/<[^>]+>/g, "").replace(/\s+/g, " ")
}

/** The comma-separated names after `label:` in the RPC sentence; empty when the shape is gone. */
const namedList = (label: string): string[] => {
  const match = new RegExp(`${label}: ([A-Za-z]+(?:, [A-Za-z]+)*)`).exec(rpcSectionText())
  return match?.[1]?.split(", ") ?? []
}

describe("docs/runtime.html RPC surface parity", () => {
  test("the RPC sentence parses: both lists are non-empty", () => {
    expect(namedList("RPC methods").length).toBeGreaterThan(0)
    expect(namedList("RPC events").length).toBeGreaterThan(0)
  })

  test("the page names exactly the methods GoalRpc defines", () => {
    expect(namedList("RPC methods").sort()).toEqual(Object.keys(GoalRpc.methods).sort())
  })

  test("the page names exactly the events GoalRpc defines", () => {
    expect(namedList("RPC events").sort()).toEqual(Object.keys(GoalRpc.events).sort())
  })
})

/** The one card that documents `src/runtime/rpc.ts`, tags stripped, as a reader sees it. */
const rpcCardText = (): string => {
  const card = /<div class="card">[^\n]*src\/runtime\/rpc\.ts[^\n]*<\/div>/.exec(coreHtml)?.[0]
  expect(card).toBeDefined()
  return (card ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")
}

describe("docs/core.html RPC card parity", () => {
  test("the rpc.ts card names every GoalRpc method and event", () => {
    const card = rpcCardText()
    for (const name of [...Object.keys(GoalRpc.methods), ...Object.keys(GoalRpc.events)]) expect(card).toMatch(new RegExp(`\\b${name}\\b`))
  })
})
