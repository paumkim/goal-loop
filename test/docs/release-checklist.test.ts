/**
 * RELEASE-CHECKLIST.md mixes a current release procedure with the frozen 1.1.0 record.
 * The current procedure must come first and say so plainly, so a maintainer never
 * rename-and-reruns the historical steps under the old opencode-goalv2 names.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

const checklist = read("RELEASE-CHECKLIST.md")
const contributing = read("CONTRIBUTING.md")

describe("release checklist current-vs-historical framing", () => {
  test("the do-not-follow banner precedes the historical 1.1.0 record", () => {
    const banner = checklist.indexOf("Do not follow the 1.1.0 steps below")
    const historical = checklist.indexOf("Historical record — opencode-goalv2 1.1.0")
    expect(banner, "top banner must warn against the 1.1.0 steps").toBeGreaterThanOrEqual(0)
    expect(historical, "historical heading must be present").toBeGreaterThan(banner)
  })

  test("the current procedure names the version source and the gates", () => {
    const current = checklist.slice(0, checklist.indexOf("Historical record — opencode-goalv2 1.1.0"))
    expect(current).toContain("Current release procedure")
    expect(current).toContain("package.json")
    expect(current).toContain("bun run release:prepare")
    expect(current).toContain("bun run check")
  })

  test("no text invites re-running the historical steps under the new names", () => {
    expect(checklist).not.toContain("when re-running a step today")
  })

  test("CONTRIBUTING points at the current procedure, not the whole frozen file", () => {
    expect(contributing).toContain("current release procedure is at the top of `RELEASE-CHECKLIST.md`")
  })
})
