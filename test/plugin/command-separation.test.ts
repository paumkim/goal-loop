/**
 * Separation guard for the retired command surfaces. `/goal` and `/loop` were different functionalities
 * with different owners; `/loop` is now deleted and `/goal` is retired in favor of the host's native
 * `/goal`, kept loadable only behind the test-only legacy seam. These checks keep the goal surface in
 * its own files and out of the work loop's.
 *
 * Separation is asserted on the import graph (specifiers resolved per file, comments stripped), not
 * on source text: a cross-import cannot hide in a comment or a dead branch, and a rename or reformat
 * of either surface cannot false-red this file. Command registration is behavioral: the real
 * registrar is run against a capturing editor and the registered names are asserted.
 */
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, normalize } from "node:path"
import { parseGoalCommand as facadeGoal } from "../../src/core/parse.ts"
import { parseGoalCommand } from "../../src/core/parse/goal.ts"
import { registerCommands } from "../../src/plugin/commands.ts"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")
const exists = (path: string): boolean => existsSync(join(ROOT, path))

/** Remove line/block comments while preserving string and template literal contents (specifiers live there). */
function stripComments(src: string): string {
  let out = ""
  let mode: "code" | "line" | "block" | "string" | "template" = "code"
  let quote = ""
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    const next = src[i + 1] ?? ""
    if (mode === "code") {
      if (c === "/" && next === "/") { mode = "line"; i++; continue }
      if (c === "/" && next === "*") { mode = "block"; i++; continue }
      if (c === '"' || c === "'") { mode = "string"; quote = c; out += c; continue }
      if (c === "`") { mode = "template"; out += c; continue }
      out += c
    } else if (mode === "line") {
      if (c === "\n") { mode = "code"; out += c }
    } else if (mode === "block") {
      if (c === "*" && next === "/") { mode = "code"; i++ }
      else if (c === "\n") out += c
    } else if (mode === "string") {
      out += c
      if (c === "\\") out += src[++i] ?? ""
      else if (c === quote) mode = "code"
    } else {
      out += c
      if (c === "\\") out += src[++i] ?? ""
      else if (c === "`") mode = "code"
    }
  }
  return out
}

interface ImportEdge {
  /** Repo-relative resolved specifier for relative imports; the raw specifier otherwise. */
  readonly resolved: string
  /** Imported binding names (the name before any `as` alias), plus any default/namespace local name. */
  readonly bindings: readonly string[]
}

function importsOf(rel: string): ImportEdge[] {
  const text = stripComments(read(rel))
  const edges: ImportEdge[] = []
  const pattern = /\b(?:import|export)\s+(?:type\s+)?(?:([^;'"]*?)\s+from\s+)?["']([^"']+)["']/g
  for (const match of text.matchAll(pattern)) {
    const clause = (match[1] ?? "").trim()
    const specifier = match[2]!
    const bindings: string[] = []
    const named = /\{([^}]*)\}/.exec(clause)?.[1]
    if (named) {
      for (const part of named.split(",")) {
        const name = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]?.trim()
        if (name) bindings.push(name)
      }
    }
    const head = clause.replace(/\{[^}]*\}/, "").trim().replace(/,$/, "").trim()
    if (head && head !== "*") {
      const ns = /\*\s+as\s+(\w+)/.exec(head)?.[1]
      bindings.push(ns ?? head.replace(/^type\s+/, "").trim())
    } else if (head === "*") {
      bindings.push("*")
    }
    const resolved = specifier.startsWith(".")
      ? normalize(join(dirname(rel), specifier)).replace(/\.(ts|tsx|mts|cts)$/, "")
      : specifier
    edges.push({ resolved, bindings })
  }
  return edges
}

const resolvedOf = (rel: string): string[] => importsOf(rel).map((e) => e.resolved)
const bindingsOf = (rel: string): Set<string> => new Set(importsOf(rel).flatMap((e) => e.bindings))

const GOAL_SURFACE = "src/plugin/goal/command.ts"

describe("/goal separation from the work loop", () => {
  test("the goal surface stays; the retired /loop files are gone", () => {
    for (const path of ["src/plugin/goal/command.ts", "src/core/parse/goal.ts"]) expect(exists(path), path).toBe(true)
    for (const path of [
      "src/plugin/goal-loop/command.ts",
      "src/plugin/goal-loop/bare.ts",
      "src/plugin/goal-loop/raw-directive.ts",
      "src/core/parse/loop.ts",
    ]) expect(exists(path), path).toBe(false)
  })

  test("the facade re-exports the goal parser and no loop parser", () => {
    expect(facadeGoal).toBe(parseGoalCommand)
    expect(parseGoalCommand("clear", 10)).toEqual({ type: "clear" })
  })

  test("the import-graph extractor sees real edges and ignores comments", () => {
    // The facade must yield its re-export edge, and a specifier mentioned only in a comment must
    // not register as an edge (the failure mode of the old text pins).
    expect(resolvedOf("src/core/parse.ts")).toContain("src/core/parse/goal")
    expect(resolvedOf("src/core/parse.ts")).not.toContain("src/core/parse/loop")
  })

  test("the goal surface does not import the work loop's modules", () => {
    for (const target of resolvedOf(GOAL_SURFACE)) {
      expect(target.startsWith("src/plugin/goal-loop/"), `${GOAL_SURFACE} imports ${target}`).toBe(false)
    }
  })

  test("the registration facade only delegates and never arms or parses itself", () => {
    const facade = "src/plugin/commands.ts"
    const bindings = bindingsOf(facade)
    // `/goal` and `/loop` are retired by default; their surfaces stay importable only behind the
    // test-only legacyCommands seam (see command-registration.test.ts).
    expect(bindings.has("executeGoalCommand")).toBe(true)
    expect(bindings.has("executeGoalLoopCommand")).toBe(false)
    expect(bindings.has("executeResetContextCommand")).toBe(true)
    expect(bindings.has("arm")).toBe(false)
    expect(bindings.has("parseGoalCommand")).toBe(false)
    expect(bindings.has("parseGoalLoopDirective")).toBe(false)
    // Only the shared arm kernel may call arm(); the goal surface reaches it solely through executeArming.
    expect(bindingsOf(GOAL_SURFACE).has("arm")).toBe(false)
    expect(bindingsOf(GOAL_SURFACE).has("executeArming")).toBe(true)
  })

  test("only /reset-context is registered", async () => {
    const names: string[] = []
    const editor = { add: (command: { readonly name: string }) => { names.push(command.name) } }
    const deps = {
      ctx: { command: { transform: async (cb: (e: typeof editor) => unknown) => { await cb(editor) } } },
    } as any
    await registerCommands(deps)
    expect(names).toEqual(["reset-context"])
    expect(names).not.toContain("goal")
    expect(names).not.toContain("loop")
    expect(names).not.toContain("goal-loop")
  })

  test("the shared prompt hook only handles the work trigger", () => {
    const hooks = "src/plugin/host-hooks.ts"
    expect(bindingsOf(hooks).has("handleGoalLoopDirective")).toBe(false)
    expect(bindingsOf(hooks).has("handleWorkDirective")).toBe(true)
    expect(bindingsOf(hooks).has("parseGoalLoopDirective")).toBe(false)
  })
})
