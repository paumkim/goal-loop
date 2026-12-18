/**
 * The harness workspace package is typechecked, not only executed by bun: its own tsconfig
 * covers every source tree it ships (src, test, pi-extension) with the repo's strict options,
 * and the root gate runs that typecheck before the package tests. Without the wiring the
 * package's TypeScript would run with no checker at all (the root tsconfig includes only the
 * root trees).
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const HARNESS = join(ROOT, "packages", "harness")

const readJson = (path: string): any => JSON.parse(readFileSync(path, "utf8"))

describe("harness package typecheck wiring", () => {
  test("the package tsconfig covers src, test and pi-extension with the repo's strict options", () => {
    const tsconfig = readJson(join(HARNESS, "tsconfig.json"))
    expect(tsconfig.include).toEqual(["src", "test", "pi-extension"])
    expect(tsconfig.compilerOptions.strict).toBe(true)
    expect(tsconfig.compilerOptions.noUnusedParameters).toBe(true)
    expect(tsconfig.compilerOptions.noEmit).toBe(true)
  })

  test("the package exposes the typecheck and the root gate runs it before the tests", () => {
    expect(readJson(join(HARNESS, "package.json")).scripts.typecheck).toContain("tsc --noEmit")
    expect(readJson(join(ROOT, "package.json")).scripts["test:harness"]).toContain("bun run typecheck")
  })
})
