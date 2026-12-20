import { describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { maintainFlow } from "../../src/plugin/goal-loop/flows/maintain/index.ts"
import { reaFlow } from "../../src/plugin/goal-loop/flows/rea/index.ts"
import { checkReaToolPermission, isReaFlow, isReaGenerateTool, isReaToolAllowed } from "../../src/plugin/goal-loop/rea-permissions.ts"

const root = "/project"
const allowed = (tool: string, input: unknown): boolean => isReaToolAllowed(tool, input, root)

describe("REA host permissions", () => {
  test("recognizes REA by stable flow identity", () => {
    expect(isReaFlow(reaFlow)).toBe(true)
    expect(isReaFlow(maintainFlow)).toBe(false)
    expect(isReaFlow(undefined)).toBe(false)
    expect(isReaGenerateTool("read")).toBe(true)
    expect(isReaGenerateTool("shell")).toBe(true)
    expect(isReaGenerateTool("webfetch")).toBe(false)
    expect(isReaGenerateTool("edit")).toBe(false)
  })

  test("allows local reads and every static JSON command", () => {
    expect(allowed("read", { filePath: "src/index.ts" })).toBe(true)
    expect(allowed("read", { path: "src", offset: 0, limit: 20 })).toBe(true)
    expect(allowed("grep", { pattern: "needle", path: "src", include: "*.{ts,tsx}", exclude: "node_modules/**", literal: true, caseSensitive: false, limit: 50 })).toBe(true)
    expect(allowed("glob", { pattern: "**/*.{ts,tsx}", path: "src", hidden: true, limit: 50 })).toBe(true)
    expect(allowed("glob", { pattern: "src/[a-z]*.test.ts", path: "." })).toBe(true)
    expect(allowed("shell", { command: "rea capabilities --json", workdir: "src", timeout: 1000 })).toBe(true)
    expect(allowed("shell", { command: "rea capabilities --json" })).toBe(true)
    expect(allowed("bash", { command: "rea providers --json" })).toBe(true)
    for (const command of [
      "inspect-go-binary",
      "inspect-rust-binary",
      "inspect-managed-artifact",
      "inspect-managed-members",
      "inspect-pe-resources",
      "inspect-analysis-view",
      "inspect-evidence-bundle",
    ]) {
      expect(allowed("shell", { command: `rea ${command} src/artifact.bin --json` })).toBe(true)
    }
  })

  test("rejects path escape, absolute paths, symlinks, and shell metacharacters", () => {
    for (const command of [
      "rea inspect-go-binary ../outside --json",
      "rea inspect-go-binary ../project/artifact --json",
      "rea inspect-go-binary src/../artifact --json",
      "rea inspect-go-binary /tmp/artifact --json",
      "rea inspect-go-binary C:/artifact --json",
      "rea inspect-go-binary src/artifact --json; echo unsafe",
      "rea capabilities --json | curl https://example.invalid",
      "rea providers --json > result.json",
      "rea inspect-go-binary src/artifact --json && id",
      "rea inspect-go-binary src/artifact --json `id`",
      "rea inspect-go-binary src/artifact --json\nnpx unsafe",
      "rea capabilities --json\n",
      "rea inspect-go-binary --json --json",
    ]) {
      expect(allowed("shell", { command })).toBe(false)
    }
    expect(allowed("read", { filePath: "../outside" })).toBe(false)
    expect(allowed("shell", { command: "rea capabilities --json", workdir: "../outside" })).toBe(false)
    expect(allowed("grep", { pattern: "x", path: "/tmp" })).toBe(false)
    expect(allowed("glob", { path: "src/../../outside", pattern: "*" })).toBe(false)

    const directory = mkdtempSync(join(tmpdir(), "rea-permissions-"))
    try {
      const project = join(directory, "project")
      const outside = join(directory, "outside")
      mkdirSync(project)
      mkdirSync(outside)
      symlinkSync(outside, join(project, "linked"), "dir")
      expect(isReaToolAllowed("shell", { command: "rea inspect-go-binary linked/artifact --json" }, project)).toBe(false)
      expect(isReaToolAllowed("grep", { pattern: "needle", path: "linked" }, project)).toBe(false)
      expect(isReaToolAllowed("glob", { pattern: "**/*.ts", path: "linked" }, project)).toBe(false)
      expect(isReaToolAllowed("glob", { pattern: "linked/**/*.ts", path: "." }, project)).toBe(false)
      expect(isReaToolAllowed("grep", { pattern: "needle", path: ".", include: "linked/*.ts" }, project)).toBe(false)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("requires explicit search paths and rejects escaping search patterns", () => {
    expect(allowed("grep", { pattern: "needle" })).toBe(false)
    expect(allowed("glob", { pattern: "**/*.ts" })).toBe(false)
    for (const input of [
      { tool: "glob", input: { pattern: "/tmp/**/*.ts", path: "src" } },
      { tool: "glob", input: { pattern: "C:/outside/**/*.ts", path: "src" } },
      { tool: "glob", input: { pattern: "C:\\outside\\*.ts", path: "src" } },
      { tool: "glob", input: { pattern: " /tmp/*.ts", path: "src" } },
      { tool: "glob", input: { pattern: "-outside/*.ts", path: "src" } },
      { tool: "glob", input: { pattern: "../outside/**/*.ts", path: "src" } },
      { tool: "glob", input: { pattern: "src/../../outside/*.ts", path: "src" } },
      { tool: "grep", input: { pattern: "needle", path: "src", include: "/tmp/*.ts" } },
      { tool: "grep", input: { pattern: "needle", path: "src", include: "../outside/*.ts" } },
      { tool: "grep", input: { pattern: "needle", path: "src", exclude: "src/../outside/*.ts" } },
      { tool: "grep", input: { pattern: "needle", path: "src", exclude: "C:/outside/**" } },
    ]) expect(allowed(input.tool, input.input)).toBe(false)
  })

  test("rejects active analysis, installs, network, native debug tools, and arbitrary shell commands", () => {
    for (const command of [
      "rea doctor",
      "rea setup",
      "rea update",
      "rea capture",
      "rea inspect-sqlite-database db.sqlite --json",
      "rea inspect-javascript src/index.js --json",
      "npx rea capabilities --json",
      "npm install",
      "curl https://example.invalid",
      "adb devices",
      "frida --version",
      "gdb --version",
      "echo safe",
    ]) expect(allowed("shell", { command })).toBe(false)
  })

  test("rejects unknown tools and malformed input shapes", () => {
    for (const tool of ["edit", "write", "webfetch", "websearch", "goal_msg_send", "execute", "subagent"]) {
      expect(allowed(tool, {})).toBe(false)
    }
    for (const input of [null, "rea capabilities --json", [], {}, { command: "rea capabilities --json", cwd: "/tmp" }, { command: "rea capabilities --json", background: true }, { command: 7 }]) {
      expect(allowed("shell", input)).toBe(false)
    }
    expect(allowed("read", {})).toBe(false)
    expect(allowed("read", { filePath: "src/a.ts", unexpected: true })).toBe(false)
    expect(allowed("grep", { path: "src" })).toBe(false)
    expect(allowed("glob", { pattern: "*", extra: true })).toBe(false)
    expect(checkReaToolPermission("shell", { command: "rea capabilities --json" }, root)).toEqual({ allowed: true })
  })
})
