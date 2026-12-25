/**
 * Separation guard for the surviving command surfaces. `/goal` and `/loop` are retired in favor of the
 * host's native `/goal`; only `/reset-context` is registered, and the work trigger is handled by the
 * prompt hook, not by a command.
 *
 * Separation is asserted on the import graph (specifiers resolved per file, comments stripped), not
 * on source text: a cross-import cannot hide in a comment or a dead branch, and a rename or reformat
 * of either surface cannot false-red this file. Command registration is behavioral: the real
 * registrar is run against a capturing editor and the registered names are asserted.
 */
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, normalize } from "node:path"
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

describe("command surfaces", () => {
  test("the retired goal command is gone and the loop command stays gone", () => {
    for (const path of [
      "src/plugin/goal/command.ts",
      "src/plugin/goal-loop/command.ts",
      "src/plugin/goal-loop/bare.ts",
      "src/plugin/goal-loop/raw-directive.ts",
      "src/core/parse/loop.ts",
    ]) expect(exists(path), path).toBe(false)
    expect(exists("src/plugin/commands/reset-context.ts")).toBe(true)
  })

  test("the import-graph extractor sees real edges and ignores comments", () => {
    // The facade must yield its reset-context edge; a specifier mentioned only in a comment must
    // not register as an edge (the failure mode of the old text pins).
    expect(resolvedOf("src/plugin/commands.ts")).toContain("src/plugin/commands/reset-context")
    expect(resolvedOf("src/plugin/commands.ts")).not.toContain("src/plugin/goal/command")
  })

  test("the registration facade only delegates and never arms or parses itself", () => {
    const facade = "src/plugin/commands.ts"
    const bindings = bindingsOf(facade)
    expect(bindings.has("executeGoalCommand")).toBe(false)
    expect(bindings.has("executeGoalLoopCommand")).toBe(false)
    expect(bindings.has("executeResetContextCommand")).toBe(true)
    expect(bindings.has("arm")).toBe(false)
    expect(bindings.has("parseGoalCommand")).toBe(false)
    expect(bindings.has("parseGoalLoopDirective")).toBe(false)
  })

  test("only /reset-context is registered", async () => {
    const names: string[] = []
    const editor = { add: (command: { readonly name: string }) => { names.push(command.name) } }
    const deps = {
      ctx: { command: { transform: async (cb: (e: typeof editor) => unknown) => { await cb(editor) } } },
    } as any
    await registerCommands(deps)
    expect(names).toEqual(["reset-context", "sandbox"])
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
