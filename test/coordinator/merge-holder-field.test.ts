import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const SCRIPT = join(import.meta.dir, "..", "..", "packages", "coordinator", "bin", "coordinator")

// merge_holder_field is a shell function inside the coordinator binary; extract just its
// definition and invoke it in a fresh bash so the key is passed verbatim (no regex/shell parsing).
const fnDef = readFileSync(SCRIPT, "utf8").match(/merge_holder_field\(\) \{[\s\S]*?\n\}/)?.[0]
if (!fnDef) throw new Error("merge_holder_field definition not found in coordinator")

const mergeHolderField = (line: string, key: string) => {
  const spawned = spawnSync("bash", ["-c", `${fnDef}\nmerge_holder_field "$1" "$2"`, "_", line, key], { encoding: "utf8" })
  return { status: spawned.status, stdout: spawned.stdout.trim(), stderr: spawned.stderr }
}

const LINE = "slug=myslug branch=wt/myslug pid=123 started=2026-01-01T00:00:00Z"

describe("merge_holder_field", () => {
  test("extracts a literal field value", () => {
    const outcome = mergeHolderField(LINE, "pid")
    expect(outcome.status).toBe(0)
    expect(outcome.stdout).toBe("123")
  })

  test("matches the key literally, not as a regular expression", () => {
    // 'p.d' must not regex-match 'pid', 'p.*' must not match every key.
    expect(mergeHolderField(LINE, "p.d").stdout).toBe("")
    expect(mergeHolderField(LINE, "p.*").stdout).toBe("")
    expect(mergeHolderField(LINE, "pid.*").stdout).toBe("")
  })

  test("a key containing a slash does not break the expression or emit an error", () => {
    const outcome = mergeHolderField(LINE, "pid/x")
    expect(outcome.status).toBe(0)
    expect(outcome.stdout).toBe("")
    expect(outcome.stderr).toBe("")
  })

  test("a metacharacter key still matches a literal field with that exact name", () => {
    expect(mergeHolderField("slug=x p.d=ok pid=123", "p.d").stdout).toBe("ok")
  })

  test("returns empty for a missing key", () => {
    expect(mergeHolderField(LINE, "nope").stdout).toBe("")
  })

  test("a value containing '=' is preserved", () => {
    expect(mergeHolderField("k=a=b", "k").stdout).toBe("a=b")
  })
})
