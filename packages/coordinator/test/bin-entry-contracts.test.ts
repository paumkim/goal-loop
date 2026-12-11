/**
 * Coordinator bin entry contracts: the executable entry point follows the
 * sole -h/--help parity every sibling CLI pins (stdout, exit 0), while the
 * two sourced libraries refuse direct execution instead of silently
 * succeeding as no-ops despite their "never executed directly" headers.
 * `--help` with extra arguments on advancement-checklist stays exit 2.
 */
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { describe, expect, test } from "bun:test"

const BIN = join(import.meta.dir, "..", "bin")
const ADVANCEMENT = join(BIN, "advancement-checklist")
const COORDINATOR = join(BIN, "coordinator")
const LIBS = ["merge-next.sh", "opencode-sessions.sh"] as const

describe("advancement-checklist sole -h/--help", () => {
  for (const flag of ["-h", "--help"]) {
    test(`sole ${flag} exits 0 with usage on stdout`, () => {
      const r = spawnSync("bash", [ADVANCEMENT, flag], { encoding: "utf8" })
      expect(r.status).toBe(0)
      expect(r.stdout).toContain("usage: advancement-checklist <repo> <old-ref> <new-ref> <slug> <green:yes|no>")
      expect(r.stderr).toBe("")
    })
  }

  test("--help with an extra argument stays exit 2 with usage on stderr", () => {
    const r = spawnSync("bash", [ADVANCEMENT, "--help", "extra"], { encoding: "utf8" })
    expect(r.status).toBe(2)
    expect(r.stderr).toContain("usage: advancement-checklist")
    expect(r.stdout).toBe("")
  })
})

describe("sourced libraries refuse direct execution", () => {
  for (const name of LIBS) {
    test(`${name} executed directly exits 2 with a sourced-by error and no stdout`, () => {
      const r = spawnSync("bash", [join(BIN, name)], { encoding: "utf8" })
      expect(r.status).toBe(2)
      expect(r.stderr).toContain(`${name} is sourced by`)
      expect(r.stdout).toBe("")
    })

    test(`${name} still sources cleanly`, () => {
      const r = spawnSync("bash", ["-c", 'source "$1"', "bash", join(BIN, name)], { encoding: "utf8" })
      expect(r.status).toBe(0)
      expect(r.stderr).toBe("")
    })
  }

  test("coordinator itself still runs (it sources both libraries)", () => {
    const r = spawnSync(COORDINATOR, ["--help"], { encoding: "utf8" })
    expect(r.status).toBe(0)
    expect(r.stdout).toContain("usage: coordinator")
  })
})
