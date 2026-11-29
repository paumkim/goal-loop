/** Focused behavior pins for the CLI/backlog/JSONC rubric fixes. */
import { describe, expect, test } from "bun:test"
import { parseArgs } from "../../src/prompter/cli.ts"
import { parseBacklog, writeLineStatus } from "../../src/prompter/backlog.ts"
import { addPluginText } from "../../bin/goal-loop.mjs"

describe("prompter --repo argument forms", () => {
  test("accepts --repo=<path> (existing form)", () => {
    expect(parseArgs(["status", "--repo=/tmp/repo"]).repoFlag).toBe("/tmp/repo")
  })

  test("accepts --repo <path> (space form)", () => {
    const parsed = parseArgs(["status", "--repo", "/tmp/repo"])
    expect(parsed.repoFlag).toBe("/tmp/repo")
    expect(parsed.positional).toEqual([])
    expect(parsed.flags.size).toBe(0)
  })

  test("the space form consumes only the path, leaving flags and positionals intact", () => {
    const parsed = parseArgs(["approve", "abc123", "--repo", "/tmp/repo", "--verify"])
    expect(parsed.command).toBe("approve")
    expect(parsed.positional).toEqual(["abc123"])
    expect(parsed.repoFlag).toBe("/tmp/repo")
    expect([...parsed.flags]).toEqual(["--verify"])
  })

  test("a missing path is rejected rather than swallowed", () => {
    expect(() => parseArgs(["status", "--repo"])).toThrow(/--repo requires a path/)
    expect(() => parseArgs(["status", "--repo", "--verify"])).toThrow(/--repo requires a path/)
  })
})

describe("CRLF backlog files", () => {
  test("parseBacklog reads Windows-authored (CRLF) checkbox lines", () => {
    const lines = parseBacklog("# Backlog\r\n\r\n- [ ] first task\r\n- [x] done task\r\n")
    expect(lines.length).toBe(2)
    expect(lines[0]?.objective).toBe("first task")
    expect(lines[0]?.checked).toBe(false)
    expect(lines[1]?.objective).toBe("done task")
    expect(lines[1]?.checked).toBe(true)
  })

  test("writeLineStatus rewrites a CRLF file with consistent LF newlines", () => {
    const text = "- [ ] task one\r\n- [ ] task two\r\n"
    const target = parseBacklog(text)[1]!
    const out = writeLineStatus(text, target, "in_review", "abc123", false)
    expect(out).toBe("- [ ] task one\n- [ ] task two <!-- prompter: in_review id=abc123 -->\n")
    expect(out).not.toContain("\r")
  })
})

describe("JSONC tokenizer", () => {
  test("rejects an unterminated string with a clear error", () => {
    expect(() => addPluginText('{"plugins": ["unterminated')).toThrow(/unterminated string/i)
  })

  test("rejects a trailing escape instead of reading past the end of input", () => {
    expect(() => addPluginText('{"plugins": ["bad\\')).toThrow(/unterminated string/i)
  })

  test("still parses well-formed JSONC", () => {
    const out = addPluginText('{\n  "plugins": []\n}\n')
    expect(out.already).toBe(false)
    expect(out.text).toContain("github:paumkim/goal-loop")
  })
})
