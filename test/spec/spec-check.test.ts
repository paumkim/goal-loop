/**
 * Unit tests for the pure helpers inside `script/gate/spec-check.ts` (count diagnosis and report
 * formatting). Importing the module must have no side effects — `main()` only runs under
 * `import.meta.main`, so these tests never shell out to npm or bun test.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { BUN_RED_ERROR, PACK_PROBE_ERROR, PACK_SIZE_ERROR, TEST_SUMMARY_ERROR, TARBALL_MAX_BYTES, TARBALL_MIN_BYTES, diagnose, formatFailures, formatOk, packFileCount, packTarballSize, parseBunTestPassCount, tarballSizeError } from "../../script/gate/spec-check.ts"
import { CHECK_ORDER } from "../../script/gate/check-runner.ts"

describe("diagnose", () => {
  test("empty failures when both probes are green and parseable", () => {
    expect(diagnose({ files: 41, testsGreen: true, tests: 488 })).toEqual([])
  })

  test("a red bun test is always a failure, whatever the counts", () => {
    expect(diagnose({ files: 41, testsGreen: false, tests: 999 })).toEqual([BUN_RED_ERROR])
  })

  test("an unparseable green summary is a failure (never claim a green suite without a count)", () => {
    expect(diagnose({ files: 41, testsGreen: true, tests: undefined })).toEqual([TEST_SUMMARY_ERROR])
  })

  test("a missing file count is a failure when no probe error already names it", () => {
    expect(diagnose({ files: undefined, testsGreen: true, tests: 488 })).toEqual([PACK_PROBE_ERROR])
    expect(diagnose({ files: -1, testsGreen: true, tests: 488 })).toEqual([PACK_PROBE_ERROR])
  })

  test("probe errors are preserved verbatim and are not double-reported as a missing file count", () => {
    const result = diagnose({ files: undefined, testsGreen: true, tests: 488 }, ["npm pack --dry-run --json failed: spawn npm ENOENT"])
    expect(result).toEqual(["npm pack --dry-run --json failed: spawn npm ENOENT"])
  })

  test("multiple independent failures are all listed, probe errors first", () => {
    const result = diagnose({ files: undefined, testsGreen: false }, ["warning: slow npm"])
    expect(result).toEqual(["warning: slow npm", BUN_RED_ERROR])
  })

  test("a tarball size inside the band (edges included) is green", () => {
    expect(diagnose({ files: 41, tarballBytes: TARBALL_MIN_BYTES, testsGreen: true, tests: 488 })).toEqual([])
    expect(diagnose({ files: 41, tarballBytes: TARBALL_MAX_BYTES, testsGreen: true, tests: 488 })).toEqual([])
  })

  test("a tarball size below or above the band fails naming the measured size and the band", () => {
    expect(diagnose({ files: 41, tarballBytes: TARBALL_MIN_BYTES - 1, testsGreen: true, tests: 488 })).toEqual([tarballSizeError(TARBALL_MIN_BYTES - 1)])
    expect(diagnose({ files: 41, tarballBytes: TARBALL_MAX_BYTES + 1, testsGreen: true, tests: 488 })).toEqual([tarballSizeError(TARBALL_MAX_BYTES + 1)])
    expect(tarballSizeError(123)).toContain("123 bytes")
    expect(tarballSizeError(123)).toContain(`${TARBALL_MIN_BYTES}..${TARBALL_MAX_BYTES}`)
  })

  test("an unparseable tarball size is the pack-size failure, never double-reported behind a probe error", () => {
    expect(diagnose({ files: 41, tarballBytes: -1, testsGreen: true, tests: 488 })).toEqual([PACK_SIZE_ERROR])
    expect(diagnose({ files: 41, tarballBytes: -1, testsGreen: true, tests: 488 }, ["npm pack --dry-run --json failed: spawn npm ENOENT"])).toEqual([
      "npm pack --dry-run --json failed: spawn npm ENOENT",
    ])
  })

  test("a bun launch failure is named as such, not as 'a test failed'", () => {
    expect(diagnose({ files: 41, testsGreen: false, bunLaunchError: "spawn bun ENOENT" })).toEqual([
      "bun test failed to launch: spawn bun ENOENT",
    ])
  })
})

describe("packFileCount", () => {
  test("counts files only for an array payload whose first entry has a files array", () => {
    expect(packFileCount([{ files: ["a", "b"] }])).toBe(2)
    expect(packFileCount([{ files: [] }])).toBe(0)
  })

  test("a string files field and other invalid shapes diagnose as the existing failure", () => {
    for (const parsed of [{ files: ["a"] }, null, [], [{}], [{ files: "abc" }], [{ files: 3 }], "x"]) {
      expect(packFileCount(parsed)).toBe(-1)
    }
    expect(diagnose({ files: packFileCount([{ files: "abc" }]), testsGreen: true, tests: 488 })).toEqual([PACK_PROBE_ERROR])
  })
})

describe("packTarballSize", () => {
  test("reads the byte size only for an array payload whose first entry has a finite non-negative size", () => {
    expect(packTarballSize([{ size: 683486, files: [] }])).toBe(683486)
    expect(packTarballSize([{ size: 0 }])).toBe(0)
  })

  test("a string size and other invalid shapes diagnose as the missing-size failure", () => {
    for (const parsed of [{ size: 1 }, null, [], [{}], [{ size: "683486" }], [{ size: -1 }], [{ size: Number.NaN }], "x"]) {
      expect(packTarballSize(parsed)).toBe(-1)
    }
    expect(diagnose({ files: 41, tarballBytes: packTarballSize([{ size: "big" }]), testsGreen: true, tests: 488 })).toEqual([PACK_SIZE_ERROR])
  })
})

describe("report formatting", () => {
  test("formatFailures prefixes every line with '  - ' under the header", () => {
    expect(formatFailures(["one", "two"])).toBe("spec-check: computed counts are not green:\n  - one\n  - two")
  })

  test("formatOk reports the computed counts as gate-time facts, with no stored marker", () => {
    expect(formatOk({ files: 41, tests: 488 })).toBe("spec-check: ok (41 files, 488 tests — computed at gate time)")
  })

  test("formatOk includes the tarball byte size when the probe reported one", () => {
    expect(formatOk({ files: 41, tests: 488, tarballBytes: 683486 })).toBe("spec-check: ok (41 files, 683486 bytes, 488 tests — computed at gate time)")
  })

  test("the error constants name the exact probes", () => {
    expect(PACK_PROBE_ERROR).toContain("npm pack --dry-run --json")
    expect(PACK_SIZE_ERROR).toContain("tarball size")
    expect(BUN_RED_ERROR).toContain("bun test")
    expect(TEST_SUMMARY_ERROR).toContain("bun test")
  })
})

describe("the check gate runs the suite once", () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "package.json"), "utf8")) as {
    scripts: Record<string, string>
  }

  test("check does not spawn bun test directly — check:spec is the single probe", () => {
    expect(pkg.scripts.check).not.toContain("bun test")
    // `check` delegates to the parallel runner; check:spec reaches the gate
    // through the runner's plan, and merge-next's spec-dedupe detector keys
    // on the runner name in scripts.check.
    expect(pkg.scripts.check).toContain("check-runner")
    expect(CHECK_ORDER).toContain("check:spec")
  })

  test("check:spec still runs the real suite so a red tree fails the gate", () => {
    expect(pkg.scripts["check:spec"]).toBe("bun script/gate/spec-check.ts")
  })
})

describe("parseBunTestPassCount", () => {
  test("parses the summary line from merged reporter output", () => {
    expect(parseBunTestPassCount("\n 1373 pass\n 0 fail\n 28 snapshots, 4658 expect() calls\n")).toBe(1373)
  })

  test("a stray 'N passed'-like substring before the summary does not win", () => {
    const out = "test foo: 2 passed\n  somewhere else 5 pass\n\n  900 pass\n  0 fail\n"
    expect(parseBunTestPassCount(out)).toBe(900)
  })

  test("'passed' as a suffix never matches (word boundary)", () => {
    expect(parseBunTestPassCount("3 passed\n")).toBeUndefined()
  })

  test("takes the last anchored summary when more than one is printed", () => {
    expect(parseBunTestPassCount(" 1 pass\n 2 fail\n  42 pass\n 0 fail\n")).toBe(42)
  })

  test("returns undefined when the reporter output is unparseable", () => {
    expect(parseBunTestPassCount("")).toBeUndefined()
    expect(parseBunTestPassCount("no summary here\n")).toBeUndefined()
  })
})
