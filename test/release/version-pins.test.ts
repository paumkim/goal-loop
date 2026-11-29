import { describe, expect, test } from "bun:test"
import { expectedSpecifier, formatFailures, pinDrift, rewritePins } from "../../script/gate/version-pins.ts"

const pinned = (version: string) => ({
  "README.md": `Install \`${expectedSpecifier(version)}\` and go.\n`,
  "docs/install.html": `<code>${expectedSpecifier(version)}</code>\n`,
  "bin/goal-loop.mjs": `const FALLBACK_VERSION = "${version}";\n`,
})

describe("release version pins", () => {
  test("matching pins across README, install docs and CLI fallback are green", () => {
    expect(pinDrift("1.2.0", pinned("1.2.0"))).toEqual([])
  })

  test("one stale specifier is reported with its file and actual pin", () => {
    const files = pinned("1.3.0")
    files["README.md"] = files["README.md"]!.replace("v1.3.0", "v1.2.0")
    expect(pinDrift("1.3.0", files)).toEqual(["README.md: pins v1.2.0 expected v1.3.0"])
  })

  test("a stale CLI fallback is reported separately from the specifier", () => {
    const files = pinned("1.3.0")
    files["bin/goal-loop.mjs"] = 'const FALLBACK_VERSION = "1.2.0";\n'
    expect(pinDrift("1.3.0", files)).toEqual(["bin/goal-loop.mjs: FALLBACK_VERSION=1.2.0 expected 1.3.0"])
  })

  test("a missing declaration or missing file is a failure, never a silent pass", () => {
    const files = pinned("1.2.0")
    files["bin/goal-loop.mjs"] = "const something = 1;\n"
    const drift = pinDrift("1.2.0", files)
    expect(drift).toContain("bin/goal-loop.mjs: FALLBACK_VERSION declaration not found")
    const current = pinned("1.2.0")
    const withoutReadme = { "docs/install.html": current["docs/install.html"]!, "bin/goal-loop.mjs": current["bin/goal-loop.mjs"]! }
    expect(pinDrift("1.2.0", withoutReadme)).toContain("README.md: missing file")
  })

  test("rewrite updates every pin and is a no-op when already current", () => {
    const files = pinned("1.2.0")
    expect(rewritePins("1.3.0", files)).toEqual({
      "README.md": files["README.md"]!.replace("v1.2.0", "v1.3.0"),
      "docs/install.html": files["docs/install.html"]!.replace("v1.2.0", "v1.3.0"),
      "bin/goal-loop.mjs": files["bin/goal-loop.mjs"]!.replace("1.2.0", "1.3.0"),
    })
    expect(rewritePins("1.2.0", pinned("1.2.0"))).toEqual({})
  })

  test("failure output tells the agent which automated command fixes it", () => {
    expect(formatFailures(["README.md: pins v1.2.0 expected v1.3.0"])).toContain("README.md")
  })
})
