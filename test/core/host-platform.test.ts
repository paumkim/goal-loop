import { describe, expect, test } from "bun:test"
import { hostOsFamily, isWindowsHost, type HostOsFamily } from "../../src/core/foundation/host-platform.ts"

const FAMILIES: readonly HostOsFamily[] = ["linux", "macos", "windows", "other"]

describe("host platform is recognized at runtime", () => {
  test("each documented Node platform maps to its family", () => {
    expect(hostOsFamily("linux")).toBe("linux")
    expect(hostOsFamily("darwin")).toBe("macos")
    expect(hostOsFamily("win32")).toBe("windows")
    for (const platform of ["aix", "android", "freebsd", "haiku", "openbsd", "sunos", "cygwin", "netbsd"]) {
      expect(hostOsFamily(platform)).toBe("other")
    }
  })

  test("an unknown platform string is other, not an exception", () => {
    expect(hostOsFamily("")).toBe("other")
    expect(hostOsFamily("plan9")).toBe("other")
  })

  test("windows is the only host flagged by isWindowsHost", () => {
    for (const platform of ["linux", "darwin", "aix", "freebsd", "sunos", "plan9"]) {
      expect(isWindowsHost(platform)).toBe(false)
    }
    expect(isWindowsHost("win32")).toBe(true)
  })

  test("the default probes the running host instead of a baked-in value", () => {
    expect(hostOsFamily()).toBe(hostOsFamily(process.platform))
    expect(isWindowsHost()).toBe(isWindowsHost(process.platform))
    expect(FAMILIES).toContain(hostOsFamily())
  })
})
