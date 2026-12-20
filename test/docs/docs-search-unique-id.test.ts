/**
 * Regression guard for docs page ids: app.js once resolved a duplicate `id="search"`
 * and got the <section> instead of the <input>, so the first keystroke threw inside
 * DOMContentLoaded and aborted tab initialization too.
 *
 * The search bar is now the docs assistant. Two invariants still hold: every id is
 * unique per docs page, and every id assistant.js resolves exists exactly once on
 * the page that loads it.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const DOCS = join(import.meta.dir, "..", "..", "docs")
const pages = readdirSync(DOCS).filter((name) => name.endsWith(".html")).sort()
const page = (name: string): string => readFileSync(join(DOCS, name), "utf8")
const ids = (html: string): string[] => [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!)
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const tagWithId = (html: string, id: string): string | undefined =>
  new RegExp(`<[a-z][^>]*\\bid="${escape(id)}"[^>]*>`, "i").exec(html)?.[0]

const assistant = page("assistant.js")
const index = page("index.html")
// What byId actually resolves in assistant.js, and the ids its injected shell declares.
const resolved = [...assistant.matchAll(/byId\("([^"]+)"\)/g)].map((match) => match[1]!)
const shellIds = [...assistant.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]!)

describe("docs page ids", () => {
  test("every docs page declares at least one id (uniqueness pass is not vacuous)", () => {
    expect(pages.filter((name) => ids(page(name)).length === 0)).toEqual([])
  })

  test("every id is unique per docs page", () => {
    const dupes: string[] = []
    for (const name of pages) {
      const counts = new Map<string, number>()
      for (const id of ids(page(name))) counts.set(id, (counts.get(id) ?? 0) + 1)
      for (const [id, n] of counts) if (n > 1) dupes.push(`${name}: #${id} appears ${n} times`)
    }
    expect(dupes).toEqual([])
  })
})

describe("docs assistant wiring", () => {
  test("assistant.js resolves ids through byId", () => {
    expect(resolved.length).toBeGreaterThan(0)
  })

  test("every id assistant.js resolves is declared exactly once in its injected shell", () => {
    const missing = resolved.filter((id) => id !== "assistant" && shellIds.filter((candidate) => candidate === id).length !== 1)
    expect(missing).toEqual([])
    expect(assistant).toContain('section.id = "assistant"')
  })

  test("the chat input is a textarea, not the old search input", () => {
    expect(tagWithId(assistant, "chat-input")?.startsWith("<textarea")).toBe(true)
    expect(index).not.toContain('type="search"')
    expect(index).not.toContain("SEARCH_INDEX")
  })

  test("index.html loads assistant.js", () => {
    expect(index).toContain('<script src="assistant.js"></script>')
  })

  test("a restored entry renders its saved source links", () => {
    // Entries persist their sources; rendering them only for a fresh answer would lose
    // every citation link after a reload.
    const renderEntry = /const renderEntry = \(entry\) => \{([\s\S]*?)\n  \};/.exec(assistant)?.[1] ?? ""
    expect(renderEntry).toContain("renderSources(message, entry.sources)")
  })

  test("citation links use the same-origin URL check", () => {
    const renderSources = /const renderSources = \(message, sources\) => \{([\s\S]*?)\n  \};/.exec(assistant)?.[1] ?? ""
    expect(renderSources).toContain("sourceHref(source.page, source.anchor, location.href)")
  })
})

// ---------- docs assistant retrieval core ----------

interface Chunk {
  readonly page: string
  readonly heading: string
  readonly anchor: string
  readonly text: string
}
interface Index {
  readonly total: number
}
interface Hit {
  readonly chunk: Chunk
  readonly score: number
}
interface Core {
  readonly tokenize: (text: string) => string[]
  readonly buildIndex: (chunks: readonly Chunk[]) => Index
  readonly search: (index: Index, query: string, limit?: number) => Hit[]
}

const chunks: Chunk[] = [
  { page: "config.html", heading: "stallTurns", anchor: "config", text: "stallTurns pauses a goal after repeated turns without progress." },
  { page: "runtime.html", heading: "Backoff", anchor: "runtime", text: "Transient errors retry with capped exponential backoff." },
  { page: "runtime.html", heading: "Backoff", anchor: "runtime", text: "A rate limit waits for the window to clear." },
]
// A variable specifier keeps TypeScript from resolving the browser .js file as a module.
const MODULE: string = "../../docs/assistant.js"
await import(MODULE)
const core = (globalThis as unknown as { GoalLoopAssistantCore: Core }).GoalLoopAssistantCore

describe("docs assistant tokenizer", () => {
  test("drops stopwords and folds plurals", () => {
    expect(core.tokenize("The pauses and retries")).toEqual(["pause", "retry"])
  })

  test("keeps words that merely end in ss", () => {
    expect(core.tokenize("process")).toEqual(["process"])
  })
})

describe("docs assistant search", () => {
  const index = core.buildIndex(chunks)

  test("ranks the section that matches the query", () => {
    expect(core.search(index, "stall turns")[0]?.chunk.heading).toBe("stallTurns")
  })

  test("returns one hit per heading", () => {
    const hits = core.search(index, "backoff")
    expect(hits).toHaveLength(1)
    expect(hits[0]?.chunk.heading).toBe("Backoff")
  })

  test("an empty or stopword-only query matches nothing", () => {
    expect(core.search(index, "")).toEqual([])
    expect(core.search(index, "the and of")).toEqual([])
  })

  test("respects the limit", () => {
    expect(core.search(index, "goal backoff", 1)).toHaveLength(1)
  })
})

// ---------- the docked prompt bar ----------

const styles = page("styles.css")

describe("docs assistant dock", () => {
  test("the chat is docked at the bottom center", () => {
    expect(assistant).toContain('<div class="chat-dock">')
    const dock = /\.chat-dock\{([^}]*)\}/.exec(styles)?.[1] ?? ""
    expect(dock).toContain("position:fixed")
    expect(dock).toContain("bottom:")
    expect(dock).toContain("left:50%")
    expect(dock).toContain("translateX(-50%)")
  })

  test("the dock starts as just the prompt bar", () => {
    const log = /<div class="chat-log" id="chat-log"[^>]*>(.*?)<\/div>/s.exec(assistant)?.[1] ?? ""
    expect(log.trim()).toBe("")
    expect(styles).toContain(".chat-log:empty{display:none}")
    expect(assistant).toContain("entries = readLog()")
  })

  test("the page reserves the space the fixed dock can cover", () => {
    // The dock floats over the page, so the body must reserve its tallest size (the log
    // cap plus the form and settings rows) or the end of the page hides under it.
    const reserve = /body:has\(\.chat-dock\)\{padding-bottom:([^}]*)\}/.exec(styles)?.[1] ?? ""
    expect(reserve).toContain("min(45vh,420px)")
    expect(reserve).not.toMatch(/^\d+rem$/)
  })
})
