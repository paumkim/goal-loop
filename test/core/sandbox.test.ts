/**
 * The session sandbox policy: option parsing, per-session override resolution, containment and the
 * composer chip text. Pure module, so every case runs headlessly.
 */
import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  effectiveSandbox,
  isUntrustedModel,
  resolveSandboxPolicy,
  SANDBOX_DEFAULTS,
  SANDBOX_METADATA_KEY,
  sandboxChip,
  sandboxDenialMessage,
  sandboxEscape,
  sandboxOverride,
  sandboxTargets,
  type SandboxPolicy,
} from "../../src/core/foundation/sandbox.ts"

const policy = (overrides: Partial<SandboxPolicy> = {}): SandboxPolicy => ({ ...SANDBOX_DEFAULTS, ...overrides })
const ROOT = "/repo"

describe("the sandbox plugin option", () => {
  test("absent and blank values fall back to off without a report", () => {
    const reports: string[] = []
    expect(resolveSandboxPolicy(undefined, (field) => reports.push(field))).toEqual(SANDBOX_DEFAULTS)
    expect(reports).toEqual([])
  })

  test("a string is the mode shorthand", () => {
    expect(resolveSandboxPolicy("repo", () => {}).mode).toBe("repo")
    expect(resolveSandboxPolicy("allowlist", () => {}).mode).toBe("allowlist")
  })

  test("an object carries mode, roots and the untrusted coupling lists", () => {
    const resolved = resolveSandboxPolicy(
      { mode: "allowlist", roots: ["src", "/shared"], untrustedProviders: ["freepi"], untrustedModels: ["freepi/model-x"] },
      () => {},
    )
    expect(resolved).toEqual({
      mode: "allowlist",
      roots: ["src", "/shared"],
      untrustedProviders: ["freepi"],
      untrustedModels: ["freepi/model-x"],
    })
  })

  test("present-but-invalid fields report once and keep the default", () => {
    const reports: string[] = []
    const resolved = resolveSandboxPolicy({ mode: "everything", roots: [""] }, (field, expected) => reports.push(`${field}:${expected}`))
    expect(resolved.mode).toBe("off")
    expect(resolved.roots).toEqual([])
    expect(reports).toEqual(["sandbox.mode:\"off\", \"repo\" or \"allowlist\"", "sandbox.roots:non-empty strings"])
  })

  test("a non-string, non-object option reports and falls back", () => {
    const reports: string[] = []
    expect(resolveSandboxPolicy(42, (field) => reports.push(field))).toEqual(SANDBOX_DEFAULTS)
    expect(reports).toEqual(["sandbox"])
  })
})

describe("effective per-session state", () => {
  test("off for a trusted model under the default policy", () => {
    expect(effectiveSandbox(policy(), { root: ROOT })).toEqual({ mode: "off", roots: [] })
  })

  test("an untrusted provider gets the repo sandbox even when the default is off", () => {
    const state = effectiveSandbox(policy({ untrustedProviders: ["freepi"] }), { root: ROOT, model: { providerID: "freepi", id: "m" } })
    expect(state).toEqual({ mode: "repo", roots: [ROOT] })
  })

  test("an untrusted model matches on the full provider/id", () => {
    const configured = policy({ untrustedModels: ["freepi/model-x"] })
    expect(isUntrustedModel(configured, { providerID: "freepi", id: "model-x" })).toBe(true)
    expect(isUntrustedModel(configured, { providerID: "freepi", id: "model-y" })).toBe(false)
  })

  test("an explicit session override wins, including an explicit off over the untrusted coupling", () => {
    const metadata = { [SANDBOX_METADATA_KEY]: { mode: "off" } }
    const state = effectiveSandbox(policy({ untrustedProviders: ["freepi"] }), { root: ROOT, model: { providerID: "freepi", id: "m" }, metadata })
    expect(state.mode).toBe("off")
  })

  test("allowlist roots resolve against the session root, and an empty list falls back to it", () => {
    const configured = policy({ mode: "allowlist", roots: ["src", "/shared"] })
    expect(effectiveSandbox(configured, { root: ROOT }).roots).toEqual(["/repo/src", "/shared"])
    expect(effectiveSandbox(policy({ mode: "allowlist" }), { root: ROOT }).roots).toEqual([ROOT])
  })

  test("a malformed metadata override is no override", () => {
    expect(sandboxOverride({ [SANDBOX_METADATA_KEY]: "repo" })).toBeUndefined()
    expect(sandboxOverride(undefined)).toBeUndefined()
  })
})

describe("containment", () => {
  test("a target inside one root passes; a sibling, a parent and a traversal escape", () => {
    expect(sandboxEscape([ROOT], ["/repo/src/a.ts", "/repo"])).toBeUndefined()
    expect(sandboxEscape([ROOT], ["/repo-other/a.ts"])).toBe("/repo-other/a.ts")
    expect(sandboxEscape([ROOT], ["/etc/passwd"])).toBe("/etc/passwd")
    expect(sandboxEscape([ROOT], ["/repo/../etc/passwd"])).toBe("/repo/../etc/passwd")
  })

  test("a symlink out of the root is an escape", () => {
    const base = mkdtempSync(join(tmpdir(), "sandbox-"))
    try {
      const root = join(base, "repo")
      mkdirSync(root)
      symlinkSync("/etc", join(root, "escape"))
      expect(sandboxEscape([root], [join(root, "inside.txt")])).toBeUndefined()
      expect(sandboxEscape([root], [join(root, "escape", "passwd")])).toBe(join(root, "escape", "passwd"))
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  test("no roots contain nothing", () => {
    expect(sandboxEscape([], ["/repo/a.ts"])).toBe("/repo/a.ts")
  })

  test("the denial message names the tool, the target and the roots", () => {
    expect(sandboxDenialMessage("read", "/etc/passwd", ["/repo"])).toBe("sandbox: read may not touch /etc/passwd; this session is restricted to /repo.")
  })
})

describe("tool path targets", () => {
  test("path fields resolve against the session root", () => {
    expect(sandboxTargets("read", { filePath: "src/a.ts" }, ROOT)).toEqual(["/repo/src/a.ts"])
    expect(sandboxTargets("write", { filePath: "/etc/passwd" }, ROOT)).toEqual(["/etc/passwd"])
    expect(sandboxTargets("bash", { workdir: "/tmp" }, ROOT)).toEqual(["/tmp"])
  })

  test("a shell command contributes its explicit absolute paths, devices excluded", () => {
    expect(sandboxTargets("bash", { command: "cat /etc/passwd 2>/dev/null && cd /repo/src" }, ROOT)).toEqual(["/etc/passwd", "/repo/src"])
    expect(sandboxTargets("bash", { command: "echo hi >/dev/null" }, ROOT)).toEqual([])
  })

  test("relative command paths stay inside the root by construction", () => {
    expect(sandboxTargets("bash", { command: "rm -rf src && cat 1/2" }, ROOT)).toEqual([])
  })

  test("glob checks an absolute pattern; grep does not treat its pattern as a path", () => {
    expect(sandboxTargets("glob", { pattern: "/etc/**/*.conf" }, ROOT)).toEqual(["/etc/**/*.conf"])
    expect(sandboxTargets("grep", { pattern: "/etc", path: "src" }, ROOT)).toEqual(["/repo/src"])
  })

  test("a non-record input has no targets", () => {
    expect(sandboxTargets("read", undefined, ROOT)).toEqual([])
  })
})

describe("the composer chip", () => {
  test("active restrictions paint their mode", () => {
    expect(sandboxChip({ mode: "repo", roots: [ROOT] }, false)).toEqual({ text: "sandbox repo", warning: false })
    expect(sandboxChip({ mode: "allowlist", roots: ["/shared"] }, false)).toEqual({ text: "sandbox shared", warning: false })
    expect(sandboxChip({ mode: "allowlist", roots: ["/a", "/b"] }, false)).toEqual({ text: "sandbox 2 roots", warning: false })
  })

  test("off paints nothing for a trusted model and a warning for an untrusted one", () => {
    expect(sandboxChip({ mode: "off", roots: [] }, false)).toBeUndefined()
    expect(sandboxChip({ mode: "off", roots: [] }, true)).toEqual({ text: "sandbox unlocked", warning: true })
  })
})
