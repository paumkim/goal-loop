/**
 * Docs citation guard.
 *
 * SPEC.md is read in two regions. Its current-behavior region (before `## Acceptance criteria`)
 * cites no `file.ts[x]:N` lines at all: live prose names symbols, which do not drift. Its historical
 * workstream log is frozen and may cite modules that the goal-machinery retirement deleted; those
 * citations are archival, so this guard keeps the archive non-vacuous and structurally valid where
 * the file still exists instead of pretending the deleted modules are live.
 *
 * docs/* cites `file · symbol` instead of file:line (HTML re-anchored 2026-11-17, Markdown 2026-11-28):
 * line citations drifted semantically on every workstream — lines existed but pointed at the wrong
 * constructs — while the docs:check freshness gate only verifies stamps and the changelog, so the rot
 * passed CI invisibly. This test therefore forbids `file.ts[x]:N` citations anywhere under docs/
 * outright: if one reappears, point it at a symbol instead of a line.
 *
 * Bare `:NNN` fragments without an attached `file.ts[x]` token cannot be attributed to a file and are
 * ignored by both scopes.
 */
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join, relative } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")

/** Root-relative first, then the source-tree fallbacks for refs written without a directory prefix (`git.ts:146`). */
const CANDIDATE_DIRS = [".", "src", "src/core", "src/core/foundation", "src/core/coordinator", "src/core/evidence", "src/core/telemetry", "src/core/ui", "src/core/errors", "src/core/provider", "src/core/prompts", "src/core/parse", "src/runtime", "src/plugin", "src/plugin/goal-loop", "src/plugin/hooks", "src/plugin/commands", "src/tui", "test", "script", "bin", "docs"]

const resolve = (ref: string): string | undefined => {
  for (const dir of CANDIDATE_DIRS) {
    const candidate = join(ROOT, dir, ref)
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

const docPages = readdirSync(join(ROOT, "docs"))
  .filter((name) => /\.(html|md)$/.test(name))
  .map((name) => join("docs", name))
const docFiles = [...docPages, "SPEC.md"].sort()

interface Ref {
  readonly where: string
  readonly file: string
  readonly start: number
  readonly end: number
  readonly source: string
  readonly region: "current" | "historical"
}

/** Collect `file.ts[x]:N` refs from one text; `region` labels SPEC's live vs archived halves. */
const refsIn = (text: string, where: string, region: Ref["region"] = "current"): Ref[] => {
  const refs: Ref[] = []
  const pattern = /([A-Za-z0-9_./-]+\.tsx?):([0-9]+)(?:-([0-9]+))?/g
  for (const match of text.matchAll(pattern)) {
    const [source, refFile, startS, endS] = match as unknown as [string, string, string, string | undefined]
    refs.push({ where, file: refFile, start: Number(startS), end: endS === undefined ? Number(startS) : Number(endS), source, region })
  }
  return refs
}

const specText = readFileSync(join(ROOT, "SPEC.md"), "utf8")
const acceptanceAt = specText.indexOf("\n## Acceptance criteria")
const specCurrentText = acceptanceAt === -1 ? specText : specText.slice(0, acceptanceAt)
const specHistoricalText = acceptanceAt === -1 ? "" : specText.slice(acceptanceAt)

const refs = [
  ...docPages.flatMap((file) => refsIn(readFileSync(join(ROOT, file), "utf8"), file)),
  ...refsIn(specCurrentText, "SPEC.md", "current"),
  ...refsIn(specHistoricalText, "SPEC.md", "historical"),
]
const docsRefs = refs.filter((ref) => ref.where.startsWith("docs/"))
const currentSpecRefs = refs.filter((ref) => ref.where === "SPEC.md" && ref.region === "current")
const historicalSpecRefs = refs.filter((ref) => ref.where === "SPEC.md" && ref.region === "historical")
const resolvable = refs.filter((ref) => resolve(ref.file) !== undefined)

describe("docs line references", () => {
  test("docs/* cite file · symbol, never file:line; the historical SPEC log keeps its archived refs", () => {
    // The line-ref class drifted semantically between workstreams while the freshness gate stayed green;
    // symbol citations cannot. Forbid it here so it cannot creep back in through edits.
    expect(docsRefs.map((ref) => `${ref.where}: ${ref.source}`)).toEqual([])
    // The frozen workstream log is kept verbatim: it still carries the refs (Appendix A is frozen).
    expect(historicalSpecRefs.length).toBeGreaterThanOrEqual(20)
  })

  test("the current-behavior region of SPEC.md cites no line numbers at all", () => {
    // Live prose names symbols (`src/plugin/goal-loop/work-watcher.ts · WORK_IDLE_MS`), so a line
    // citation reappearing here means someone reintroduced the drift class the archive tolerates.
    expect(currentSpecRefs.map((ref) => ref.source)).toEqual([])
    expect(specCurrentText.length).toBeGreaterThan(200)
  })

  test("every archived SPEC.md ref that still resolves stays in bounds", () => {
    const out: string[] = []
    for (const ref of resolvable.filter((candidate) => candidate.region === "historical")) {
      const resolved = resolve(ref.file)
      if (!resolved) continue
      if (ref.start < 1) out.push(`${ref.where}: ${ref.source} -> line numbers start at 1`)
      if (ref.end < ref.start) out.push(`${ref.where}: ${ref.source} -> range end before start`)
      const lineCount = readFileSync(resolved, "utf8").split("\n").length
      if (ref.end > lineCount) out.push(`${ref.where}: ${ref.source} -> line ${ref.end} out of range (${lineCount} lines)`)
    }
    expect(out).toEqual([])
  })

  test("every single-line archived ref that still resolves lands on a non-empty line", () => {
    const out: string[] = []
    for (const ref of resolvable.filter((candidate) => candidate.region === "historical")) {
      if (ref.start !== ref.end) continue
      const resolved = resolve(ref.file)
      if (!resolved) continue
      const lines = readFileSync(resolved, "utf8").split("\n")
      if (!(lines[ref.start - 1] ?? "").trim()) out.push(`${ref.where}: ${ref.source} -> line ${ref.start} is blank`)
    }
    expect(out).toEqual([])
  })

  test("every ranged archived ref that still resolves covers at least one non-empty line", () => {
    const out: string[] = []
    for (const ref of resolvable.filter((candidate) => candidate.region === "historical")) {
      if (ref.start === ref.end) continue
      const resolved = resolve(ref.file)
      if (!resolved) continue
      const lines = readFileSync(resolved, "utf8").split("\n")
      const covered = lines.slice(ref.start - 1, ref.end).some((line) => line.trim().length > 0)
      if (!covered) out.push(`${ref.where}: ${ref.source} -> every line in ${ref.start}-${ref.end} is blank`)
    }
    expect(out).toEqual([])
  })
})

describe("docs path references", () => {
  test("every source path cited in docs/* exists on disk", () => {
    // The docs re-anchor sweep (2026-11-17) moved line refs to symbols, but a symbol migration that
    // mistypes a path (or renames a module) leaves a citation pointing at nothing. Pin the contract:
    // any `src/...`/`packages/...` token ending in a source extension must resolve.
    // docs/changelog.html is exempt: it is the generated historical behavior log, never hand-edited,
    // and its old notes may name modules that have since been deleted. docs/audits/ are dated
    // snapshots and docs/improvement-backlog.json is the archived ledger: both are frozen records,
    // so rewriting their citations would falsify history. Current-facing pages stay checked.
    const pattern = /(?:src|packages)\/[A-Za-z0-9_.\-/]+\.(?:tsx|ts|js|mjs)/g
    const offenders: string[] = []
    for (const file of docFiles) {
      if (!file.startsWith("docs/") || file === "docs/changelog.html" || file.startsWith("docs/audits/") || file === "docs/improvement-backlog.json") continue
      const text = readFileSync(join(ROOT, file), "utf8")
      for (const match of text.matchAll(pattern)) {
        if (!existsSync(join(ROOT, match[0]))) offenders.push(`${file}: ${match[0]}`)
      }
    }
    expect(offenders).toEqual([])
  })
})

/**
 * The docs symbol-export contract.
 *
 * Every card in docs/*.html ends with the path of the module it describes, and most carry an
 * `Exports` line (`<p class="card-exports">`) naming the symbols a reader can import from that
 * module. A card may name several modules on its path line, so a symbol is valid when any of them
 * exports it. The 2026-11-17
 * re-anchor made those lines symbol-citations; a symbol renamed or removed without updating the card
 * leaves the docs teaching a wrong import. The path contract above pins that the cited *file* exists;
 * this pins that the cited *symbols* are real exports of it.
 *
 * Method-style listings are allowed for a class's own methods — e.g. `AutoCompactor`
 * (`noteCompactionStarted`) — because naming a class and its main methods on one line reads correctly.
 * Those entries are listed in SYMBOL_EXPORT_ALLOWLIST below keyed by (module, symbol), and this test
 * additionally requires each allowlisted method to appear as a method definition in the module
 * (`  async name(` / `  name(`), so the allowlist is a documented exception that is still checked —
 * never a way to silence a stale claim.
 *
 * Adding an entry is a docs-shape decision: the symbol must be a method of the exported class the card
 * names. If a card wants to name something that is neither an export nor a listed class method, the
 * card is wrong — fix the card, not the allowlist.
 */
const SYMBOL_EXPORT_ALLOWLIST: ReadonlyArray<readonly [string, string]> = [
  // Methods of the exported class `AutoCompactor` (the class is what docs/core.html names and checks).
  ["src/runtime/compactor.ts", "noteCompactionEnded"],
]

describe("docs symbol-export contract", () => {
  test("every symbol in a card's Exports line is exported by the module it names (or allowlisted method-style)", () => {
    const cardPattern = /<div class="card">(.*?)<\/div>/gs
    // The card's path line is `<span class="card-path">module[, module…]</span>`; the Exports line
    // may draw symbols from any module it names.
    const pathPattern = /<span class="card-path">((?:(?:src|packages)\/[^<,\s]+\.(?:tsx|ts|js|mjs))(?:(?:,\s*(?:src|packages)\/[^<,\s]+\.(?:tsx|ts|js|mjs)))*)<\/span>/
    const exportsPattern = /<p class="card-exports"><span class="label">Exports<\/span>\s*(.*?)<\/p>/s
    const codePattern = /<code>([^<]+)<\/code>/g
    const exportDeclPattern = /export\s+(?:default\s+)?(?:async\s+)?(?:abstract\s+)?(?:const|let|var|function|class|interface|type|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g
    const exportListPattern = /export\s+(?:type\s+)?\{([^}]*)\}/gs
    const symbolPattern = /^[A-Za-z_$][A-Za-z0-9_$]*$/

    const exportedNames = (module: string): Set<string> => {
      const source = readFileSync(join(ROOT, module), "utf8")
      const names = new Set<string>()
      for (const match of source.matchAll(exportDeclPattern)) names.add(match[1] as string)
      for (const match of source.matchAll(exportListPattern)) {
        for (const part of (match[1] as string).split(",")) {
          const specifier = part.trim()
          if (!specifier) continue
          const alias = specifier.match(/^(?:type\s+)?[A-Za-z_$][A-Za-z0-9_$]*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)$/)
          const bare = specifier.match(/^(?:type\s+)?([A-Za-z_$][A-Za-z0-9_$]*)$/)
          if (alias?.[1]) names.add(alias[1])
          else if (bare?.[1]) names.add(bare[1])
        }
      }
      return names
    }

    const offenders: string[] = []
    let checkedCards = 0
    for (const file of docFiles) {
      if (!file.startsWith("docs/")) continue
      const text = readFileSync(join(ROOT, file), "utf8")
      for (const card of text.matchAll(cardPattern)) {
        const body = card[1] as string
        const pathMatch = body.match(pathPattern)
        const exportsMatch = body.match(exportsPattern)
        if (!pathMatch || !exportsMatch) continue // no Exports claim to pin (card may describe a non-module)
        checkedCards++
        const modules = (pathMatch[1] as string).split(",").map((module) => module.trim())
        const names = new Set(modules.flatMap((module) => [...exportedNames(module)]))
        for (const symbolMatch of (exportsMatch[1] as string).matchAll(codePattern)) {
          const symbol = (symbolMatch[1] as string).trim()
          if (!symbolPattern.test(symbol)) continue // a note or list fragment inside a code tag; not an importable name
          if (names.has(symbol)) continue // the happy path
          const allowlistModule = modules.find((module) => SYMBOL_EXPORT_ALLOWLIST.some(([m, s]) => m === module && s === symbol))
          if (allowlistModule) {
            // The allowlist is still checked: the method must be defined in the module (two-space-or-deeper indent,
            // like every other method in this codebase), so a renamed method cannot ride the exception.
            const methodPattern = new RegExp(`(^|\\n)\\s+(async\\s+)?${symbol}\\s*\\(`)
            if (!methodPattern.test(readFileSync(join(ROOT, allowlistModule), "utf8"))) {
              offenders.push(`${file}: ${allowlistModule} -> ${symbol} (allowlisted method-style, but no method definition found in the module)`)
            }
            continue
          }
          offenders.push(`${file}: ${modules.join(", ")} -> ${symbol} (not exported by the module, not allowlisted method-style)`)
        }
      }
    }
    // A floor, not an exact count. Both matchers once matched nothing (the cards moved to
    // `<p class="card-exports">` and `<span class="card-path">`) and this test passed while pinning
    // no symbol at all. A deliberate docs restructure may lower the count: lower the floor in the
    // same change instead of dropping the contract silently.
    expect(checkedCards).toBeGreaterThanOrEqual(20)
    expect(offenders).toEqual([])
  })
})

/**
 * The docs inline-citation contract.
 *
 * The 2026-11-17 re-anchor made docs/*.html cite `file · symbol` instead of file:line, but until this
 * pin nothing checked those citations: a citation could name a nonexistent module, or a symbol that no
 * longer exists, and no gate would notice. The path contract above pins that the cited file exists; the
 * symbol-export contract pins the `Exports:` card lines; this pins the inline `file · symbol` citations
 * in prose — every problem a reader would hit when following them.
 *
 * Scope and semantics (deliberately textual, not an AST walk):
 *   - Only citations inside <code>...</code> tags whose file part starts with `src/` or `packages/` and
 *     carries a source extension are in scope. UI copy with a middle dot ("loop · vN/M", footer texts)
 *     cites no module and is ignored.
 *   - The citation's symbol portion is split on `·` and `/`; each alternative (`evaluate()/finish()`) and
 *     each additional `·`-separated symbol (`types.ts · A · B`, all drawn from the cited module) is a
 *     claim against the same module. A trailing `()` on a part is dropped.
 *   - A component must appear as a whole identifier, never as a substring: `parseCoordinator` is not
 *     satisfied by `parseCoordinatorFrom`, and `arm` is not satisfied by `arm-time` prose. A renamed
 *     or deleted symbol therefore cannot hide behind a longer neighbour.
 *   - A part may be dotted (`GoalStore.pruneAllDirectories`, `Runtime.epoch`). Every dotted component
 *     must appear in the cited module's source (so a renamed or deleted symbol cannot hide behind its
 *     qualifier). In addition, when the part's first component resolves to a class or interface declared
 *     in the cited module, the LAST component must be defined in that construct's body — a field, method,
 *     accessor, constructor parameter property, or interface member. The body is located by finding
 *     `class|interface <Qualifier>` and brace-matching its opening `{` (skipping strings and comments).
 *     Other dotted parts (a qualifier that names no class/interface in the module — e.g. a free-function
 *     namespace or a re-export) keep the component-presence check.
 *   - The cited file must exist (root-relative to this repo).
 *
 * Adding a pass means the citation is checkable; a false offender means the citation is written in a
 * shape this test cannot attribute to the module — reword the citation to `file · symbol` form, not
 * the other way round.
 */
/**
 * Locate the body of `class <Name>` / `interface <Name>` in a TypeScript source text and return it
 * (between the outer braces). Brace matching skips string literals and comments. Returns undefined
 * when no such construct is declared in the module.
 */
const constructBody = (source: string, name: string): string | undefined => {
  const decl = new RegExp(`\\b(?:abstract\\s+|declare\\s+|export\\s+)*(?:class|interface)\\s+${name}\\b`)
  const match = decl.exec(source)
  if (!match) return undefined
  const open = source.indexOf("{", match.index)
  if (open === -1) return undefined
  let depth = 0
  let i = open
  let state: "code" | "sq" | "dq" | "tpl" | "line" | "block" = "code"
  while (i < source.length) {
    const ch = source[i] as string
    const next = source[i + 1]
    if (state === "code") {
      if (ch === "/" && next === "/") { state = "line"; i += 2; continue }
      if (ch === "/" && next === "*") { state = "block"; i += 2; continue }
      if (ch === "'") { state = "sq"; i += 1; continue }
      if (ch === '"') { state = "dq"; i += 1; continue }
      if (ch === "`") { state = "tpl"; i += 1; continue }
      if (ch === "{") depth += 1
      else if (ch === "}") { depth -= 1; if (depth === 0) return source.slice(open + 1, i) }
      i += 1
      continue
    }
    if (state === "line") { if (ch === "\n") state = "code"; i += 1; continue }
    if (state === "block") { if (ch === "*" && next === "/") { state = "code"; i += 2; continue } i += 1; continue }
    const closer = state === "sq" ? "'" : state === "dq" ? '"' : "`"
    if (ch === "\\") { i += 2; continue }
    if (ch === closer) state = "code"
    i += 1
  }
  return undefined
}

/** Whole-identifier presence: `arm` must not pass on `arm-time`, nor `parseCoordinator` on `parseCoordinatorFrom`. */
const appearsAsIdentifier = (source: string, name: string): boolean =>
  new RegExp(`(^|[^A-Za-z0-9_$])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^A-Za-z0-9_$])`).test(source)

/** Is `member` defined in a class/interface body? Textual, anchored at line start / after `{` or `;`. */
const memberDefinedInBody = (body: string, member: string): boolean => {
  const pattern = new RegExp(`(?:^|[\\n{;])\\s*(?:(?:public|private|protected|readonly|static|abstract|override|declare|async|get|set|accessor)\\s+)*${member}\\s*(?:[?(<:=;]|$)`, "m")
  return pattern.test(body)
}

describe("docs inline-citation contract", () => {
  test("every `file · symbol` citation in docs/*.html resolves (file exists; symbol components appear in that module)", () => {
    const codePattern = /<code>([^<]+)<\/code>/g
    const citationPattern = /((?:src|packages)\/[^<·]+?\.(?:tsx|ts|js|mjs))\s*·\s*([^<]+)/
    const componentPattern = /^[A-Za-z_$][A-Za-z0-9_$]*$/

    const offenders: string[] = []
    for (const file of docFiles.filter((path) => path.endsWith(".html"))) {
      const text = readFileSync(join(ROOT, file), "utf8")
      for (const codeMatch of text.matchAll(codePattern)) {
        const inner = codeMatch[1] as string
        const citation = inner.match(citationPattern)
        if (!citation) continue // no file · symbol citation inside this code tag
        const module = citation[1] as string
        const modulePath = join(ROOT, module)
        if (!existsSync(modulePath)) {
          offenders.push(`${file}: cited module does not exist: ${module} (in <code>${inner.trim()}</code>)`)
          continue
        }
        const source = readFileSync(modulePath, "utf8")
        for (const rawPart of (citation[2] as string).split("·")) {
          for (const rawAlternative of rawPart.split("/")) {
            const part = rawAlternative.trim().replace(/\(\)/g, "").trim()
            if (!part || part === ".") continue
            for (const component of part.split(".")) {
              const name = component.trim()
              if (!name) continue
              if (!componentPattern.test(name)) {
                offenders.push(`${file}: ${module} -> ${part} (component ${JSON.stringify(name)} is not a plausible symbol; reword the citation)`)
                continue
              }
              if (!appearsAsIdentifier(source, name)) {
                offenders.push(`${file}: ${module} -> ${part} (component ${name} does not appear in the module's source)`)
              }
            }
            // Membership-grade check: if the first component resolves to a class or interface in the
            // cited module, the last component must be defined in that construct's body.
            const dotted = part.split(".").map((c) => c.trim()).filter(Boolean)
            if (dotted.length >= 2) {
              const qualifier = dotted[0] as string
              const member = dotted[dotted.length - 1] as string
              const body = constructBody(source, qualifier)
              if (body !== undefined && !memberDefinedInBody(body, member)) {
                offenders.push(`${file}: ${module} -> ${part} (${qualifier} resolves to a class/interface there, but ${member} is not defined in its body — not a field, method, accessor, parameter property, or interface member)`)
              }
            }
          }
        }
      }
    }
    expect(offenders).toEqual([])
  })

  test("the runtime work-loop rows cite their defining modules inline, not the deleted controller facade", () => {
    // Bare file citations are skipped by the contract above, so a regression to the retired
    // `src/runtime/controller/loop.ts` module would pass silently.
    const runtime = readFileSync(join(ROOT, "docs/runtime.html"), "utf8")
    const workSection = runtime.split('<section id="work">')[1]?.split("</section>")[0] ?? ""
    expect(workSection).toContain("src/plugin/goal-loop/work-watcher.ts · WORK_IDLE_MS")
    expect(workSection).toContain("src/plugin/goal-loop/work-directive.ts · workRecap")
    expect(workSection).toContain("src/plugin/goal-loop/work-belt.ts · beltStepsFor")
    expect(workSection).toContain("src/plugin/goal-loop/work-model.ts · pickReplacementModel")
    expect(workSection).not.toContain("src/runtime/controller/loop.ts")
  })
})

/**
 * The src-wide wildcard re-export absence pin.
 *
 * The symbol-export and inline-citation contracts above read a cited module's *source text*. A
 * wildcard re-export (`export * from`, `export * as ns from`, `export type * from`) would let a
 * module export a symbol its own text never names, which is the one shape neither contract can
 * see — the recorded blind spot in both ("none exist in src/ today", a future one would need the
 * tests taught re-export resolution). Closing the hole by resolution would mean teaching both pins
 * to walk re-export chains; closing it by absence is simpler and just as strong: the construct
 * cannot land unnoticed, and if a module ever genuinely needs one, this pin forces the citation
 * contracts to be taught re-export resolution in the same change instead of silently weakening
 * them. Root entry surfaces (`index.ts` re-exports `src/index.ts`, `rpc.ts` wildcard-re-exports
 * `src/runtime/rpc.ts`) are out of scope because docs citations only ever name `src/`/`packages/` modules.
 *
 * Textual by design, like the rest of this file: strings and comments are blanked before the scan
 * so prose mentioning the construct (or a commented-out example) cannot trip it — only code can.
 * Named re-exports (`export { A } from "./a.ts"`, with or without `as`) are deliberately allowed:
 * the symbol-export contract already honors their aliasing.
 */
const SOURCE_FILE = /\.(?:ts|tsx)$/

const walkSources = (dir: string): string[] => {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue
      out.push(...walkSources(abs))
      continue
    }
    if (entry.isFile() && SOURCE_FILE.test(entry.name)) out.push(abs)
  }
  return out
}

/** Blank string literals and comments (newlines preserved) so only code tokens remain. */
const codeOnly = (source: string): string => {
  let out = ""
  let i = 0
  let state: "code" | "sq" | "dq" | "tpl" | "line" | "block" = "code"
  while (i < source.length) {
    const ch = source[i] as string
    const next = source[i + 1]
    if (state === "code") {
      if (ch === "/" && next === "/") { state = "line"; out += "  "; i += 2; continue }
      if (ch === "/" && next === "*") { state = "block"; out += "  "; i += 2; continue }
      if (ch === "'") { state = "sq"; out += " "; i += 1; continue }
      if (ch === '"') { state = "dq"; out += " "; i += 1; continue }
      if (ch === "`") { state = "tpl"; out += " "; i += 1; continue }
      out += ch
      i += 1
      continue
    }
    if (state === "line") { out += ch === "\n" ? "\n" : " "; if (ch === "\n") state = "code"; i += 1; continue }
    if (state === "block") { out += ch === "\n" ? "\n" : " "; if (ch === "*" && next === "/") { state = "code"; out += " "; i += 2; continue } i += 1; continue }
    const closer = state === "sq" ? "'" : state === "dq" ? '"' : "`"
    if (ch === "\\") { out += next === "\n" ? "\n" : "  "; i += 2; continue }
    if (ch === closer) { state = "code"; out += " "; i += 1; continue }
    out += ch === "\n" ? "\n" : " "
    i += 1
  }
  return out
}

describe("src-wide wildcard re-export absence", () => {
  test("no module in src/ or packages/ wildcard-re-exports (`export * from` / `export * as ns from` / `export type * from`)", () => {
    const wildcard = /\bexport\s+(?:type\s+)?\*/
    const offenders: string[] = []
    const roots = [join(ROOT, "src"), join(ROOT, "packages")].filter((dir) => existsSync(dir))
    for (const root of roots) {
      for (const abs of walkSources(root)) {
        const code = codeOnly(readFileSync(abs, "utf8"))
        const at = code.search(wildcard)
        if (at !== -1) {
          const line = code.slice(0, at).split("\n").length
          offenders.push(`${relative(ROOT, abs)}:${line}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})
