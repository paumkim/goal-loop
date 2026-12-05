/**
 * Unit tests for the pure decision points of script/release/e2e.ts (extracted to script/release/e2e-lib.ts so
 * they can be pinned without spawning a server). The executable's failure paths that stop before
 * any spawn are covered in test/e2e.test.ts; this file covers the logic they both use.
 * Not shipped (script/ and test/ are not in package.json `files`); this file lives in test/ only.
 */
import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { createServer } from "node:net"
import { join } from "node:path"
import {
  DEFAULT_MODEL,
  parseModelArg,
  resolveModel,
  buildIntendedConfig,
  decideConfigAction,
  refuseConfigMessage,
  goalExitCode,
  pollWithRetry,
  findFreePort,
  exitAfterFlush,
} from "../../script/release/e2e-lib.ts"

describe("resolveModel", () => {
  test("prefers the positional argument over E2E_MODEL and the built-in default", () => {
    expect(resolveModel("a/b", "c/d")).toBe("a/b")
  })
  test("falls back to E2E_MODEL when no argument is given", () => {
    expect(resolveModel(undefined, "c/d")).toBe("c/d")
  })
  test("falls back to the built-in default when neither is set", () => {
    expect(resolveModel(undefined, undefined)).toBe(DEFAULT_MODEL)
    expect(resolveModel(undefined, undefined)).toContain("/")
  })
})

describe("parseModelArg", () => {
  test("splits provider/model at the first slash", () => {
    expect(parseModelArg("opencode/deepseek-v4.1-flash-free")).toEqual({ providerID: "opencode", modelID: "deepseek-v4.1-flash-free" })
  })
  test("keeps slashes inside the model id (openrouter/org/model)", () => {
    expect(parseModelArg("openrouter/anthropic/claude-3")).toEqual({ providerID: "openrouter", modelID: "anthropic/claude-3" })
  })
  test.each([
    ["bare word", "openrouter"],
    ["leading slash", "/deepseek"],
    ["trailing slash", "opencode/"],
    ["double slash after provider", "opencode//"],
    ["empty string", ""],
    ["whitespace in provider", "open code/model"],
    ["whitespace in model id", "opencode/my model"],
    ["leading space", " opencode/model"],
    ["trailing space", "opencode/model "],
  ])("rejects %s with the documented error", (_label, input) => {
    expect(() => parseModelArg(input)).toThrow('model must be "provider/model"')
    expect(() => parseModelArg("openrouter")).toThrow('model must be "provider/model" (got "openrouter")')
  })
})

describe("buildIntendedConfig", () => {
  test("produces the exact two-space-indented payload with the plugin path", () => {
    expect(buildIntendedConfig("/repo/plugin")).toBe(JSON.stringify({ plugins: ["/repo/plugin"] }, null, 2))
    expect(JSON.parse(buildIntendedConfig("/repo/plugin"))).toEqual({ plugins: ["/repo/plugin"] })
  })
})

describe("decideConfigAction", () => {
  const intended = buildIntendedConfig("/repo/plugin")
  test("writes when no config exists", () => {
    expect(decideConfigAction(null, intended)).toBe("write")
  })
  test("skips when the existing config is byte-identical (idempotent rerun, no EACCES on read-only files)", () => {
    expect(decideConfigAction(intended, intended)).toBe("skip")
  })
  test("refuses when the existing config differs", () => {
    expect(decideConfigAction('{"plugins":["other"]}', intended)).toBe("refuse")
  })
})

describe("refuseConfigMessage", () => {
  test("names the offending path and points at the empty-directory contract", () => {
    const message = refuseConfigMessage("/tmp/proj/.opencode/opencode.json")
    expect(message).toContain("refusing to overwrite")
    expect(message).toContain("/tmp/proj/.opencode/opencode.json")
    expect(message).toContain("empty directory")
  })
})

describe("pollWithRetry", () => {
  test("returns a first-try success without invoking the failure hook or the delay", async () => {
    let calls = 0
    const failures: number[] = []
    const delays: number[] = []
    const polledStatus = await pollWithRetry(
      async () => {
        calls += 1
        return "achieved"
      },
      { maxAttempts: 3, delayMs: 3000, sleep: async (ms) => void delays.push(ms), onFailure: (_error, attempt) => failures.push(attempt) },
    )
    expect(polledStatus).toBe("achieved")
    expect(calls).toBe(1)
    expect(failures).toEqual([])
    expect(delays).toEqual([])
  })

  test("a transient poll failure does not abort the run: retries within budget, reports each failure, waits between tries", async () => {
    let calls = 0
    const failures: Array<[string, number]> = []
    const delays: number[] = []
    const polledStatus = await pollWithRetry(
      async () => {
        calls += 1
        if (calls < 3) throw new Error(`blip ${calls}`)
        return "active"
      },
      {
        maxAttempts: 5,
        delayMs: 3000,
        sleep: async (ms) => void delays.push(ms),
        onFailure: (error, attempt) => failures.push([String(error), attempt]),
      },
    )
    expect(polledStatus).toBe("active")
    expect(calls).toBe(3)
    expect(failures).toEqual([
      ["Error: blip 1", 1],
      ["Error: blip 2", 2],
    ])
    expect(delays).toEqual([3000, 3000])
  })

  test("exhausting the attempt budget rethrows the last failure instead of masking a dead server", async () => {
    let calls = 0
    const delays: number[] = []
    const poll = pollWithRetry(
      async () => {
        calls += 1
        throw new Error(`down ${calls}`)
      },
      { maxAttempts: 3, delayMs: 1000, sleep: async (ms) => void delays.push(ms) },
    )
    await expect(poll).rejects.toThrow("down 3")
    expect(calls).toBe(3)
    // No trailing wait after the final failed attempt.
    expect(delays).toEqual([1000, 1000])
  })

  test.each([[0], [-1], [1.5], [Number.NaN]])("rejects a non-positive-integer attempt budget (%s) before polling", async (maxAttempts) => {
    let calls = 0
    await expect(
      pollWithRetry(
        async () => {
          calls += 1
          return "active"
        },
        { maxAttempts },
      ),
    ).rejects.toThrow("maxAttempts must be a positive integer")
    expect(calls).toBe(0)
  })
})

describe("findFreePort", () => {
  test("returns an OS-assigned loopback port that can be bound after the probe closes", async () => {
    const port = await findFreePort()
    expect(Number.isInteger(port)).toBe(true)
    expect(port).toBeGreaterThan(0)
    expect(port).toBeLessThanOrEqual(65_535)
    // The picked port must really be free on loopback (the harness server's bind
    // address), not a guess from a fixed window that another run may already hold.
    const probe = createServer()
    await new Promise<void>((resolve, reject) => {
      probe.once("error", reject)
      probe.listen(port, "127.0.0.1", resolve)
    })
    await new Promise<void>((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())))
  })
})

describe("exitAfterFlush", () => {
  test("exits only after the flush completes, with the requested code", async () => {
    const order: string[] = []
    await exitAfterFlush(130, {
      flush: async () => {
        order.push("flush:start")
        await Promise.resolve()
        order.push("flush:done")
      },
      // Never resolves: the race must be won by the flush, not the timeout.
      sleep: () => new Promise<void>(() => {}),
      exit: (code) => void order.push(`exit:${code}`),
    })
    expect(order).toEqual(["flush:start", "flush:done", "exit:130"])
  })

  test("a wedged flush is bounded by the timeout instead of hanging the exit", async () => {
    const exits: number[] = []
    await exitAfterFlush(143, {
      flush: () => new Promise<void>(() => {}),
      sleep: async () => {},
      exit: (code) => void exits.push(code),
    })
    expect(exits).toEqual([143])
  })

  test("a rejecting flush still exits — diagnostics must not trap the process", async () => {
    const exits: number[] = []
    await exitAfterFlush(130, {
      flush: async () => {
        throw new Error("log stream broke")
      },
      sleep: () => new Promise<void>(() => {}),
      exit: (code) => void exits.push(code),
    })
    expect(exits).toEqual([130])
  })

  test.each([[-1], [Number.NaN]])("rejects an invalid flush timeout (%s) before flushing or exiting", async (timeoutMs) => {
    let flushed = false
    const exits: number[] = []
    await expect(
      exitAfterFlush(130, {
        flush: async () => {
          flushed = true
        },
        timeoutMs,
        exit: (code) => void exits.push(code),
      }),
    ).rejects.toThrow("timeoutMs must be a finite non-negative number")
    expect(flushed).toBe(false)
    expect(exits).toEqual([])
  })
})

describe("goalExitCode", () => {
  test("0 only for achieved", () => {
    expect(goalExitCode("achieved")).toBe(0)
  })
  test.each([["failed"], ["active"], ["interrupted"], ["impossible"], [undefined]])("1 for %s", (status) => {
    expect(goalExitCode(status as string | undefined)).toBe(1)
  })
})

describe("e2e.ts spawn guards", () => {
  const SCRIPT = join(import.meta.dir, "..", "..", "script", "release", "e2e.ts")
  test("fails fast on a missing project directory instead of creating it", () => {
    const base = mkdtempSync(join(tmpdir(), "e2e-lib-test-"))
    try {
      const missing = join(base, "does-not-exist")
      const result = spawnSync("bun", [SCRIPT, missing, "opencode/deepseek-v4.1-flash-free"], {
        encoding: "utf8",
        env: { ...process.env },
      })
      expect(result.status).not.toBe(0)
      expect(`${result.stderr}${result.stdout}`).toContain("project directory does not exist")
      expect(existsSync(missing)).toBe(false)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
})
