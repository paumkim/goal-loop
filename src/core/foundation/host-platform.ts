/**
 * Host platform, recognized at runtime.
 *
 * The operating system belongs to the machine goal-loop is installed on, not to the checkout:
 * every value here is derived from `process.platform` when it is called, so one shipped copy
 * adapts to Linux, macOS, Windows or any other host with no per-install configuration. Branch
 * on these helpers instead of hardcoding a machine name; when a step is platform-specific,
 * probe it here at the point of use.
 */

/** The OS families goal-loop has distinct behavior for. Every Node platform string maps to one of them. */
export type HostOsFamily = "linux" | "macos" | "windows" | "other"

/** Node platform string to family; anything absent is `other`, so an unknown host never throws. */
const OS_FAMILY: Readonly<Record<string, HostOsFamily>> = {
  linux: "linux",
  darwin: "macos",
  win32: "windows",
}

/**
 * Map a Node `process.platform` value to its OS family. Pure: the platform is an argument, so
 * tests can exercise every value without touching the running host.
 */
export function hostOsFamily(platform: string = process.platform): HostOsFamily {
  return OS_FAMILY[platform] ?? "other"
}

/** True on Windows, the one host whose path separators and case rules differ structurally. */
export function isWindowsHost(platform: string = process.platform): boolean {
  return hostOsFamily(platform) === "windows"
}
