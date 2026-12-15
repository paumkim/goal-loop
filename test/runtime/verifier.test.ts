/**
 * The verification gate's shell runner (`createVerifier`). The controller's `met` gate is only as
 * trustworthy as this port: it must report the real exit code and output, and it must honor its own
 * silence window. These tests pin the spawn semantics directly, because a timeout that does not converge is
 * indistinguishable from a hang at the evaluator's layer.
 */
import { describe, expect, test } from "bun:test"
import { createVerifier } from "../../src/index.ts"

const verifier = createVerifier()
const live = () => new AbortController().signal

describe("verification gate: the shell runner", () => {
  test("a passing command reports exit 0 with its output", async () => {
    const run = await verifier.verify({ command: "echo verified", cwd: "/tmp", timeoutMs: 5_000, signal: live() })
    expect(run.code).toBe(0)
    expect(run.timedOut).toBe(false)
    expect(run.output).toContain("verified")
  })
  test("an argv command runs directly with no shell: metacharacters and $ stay literal", async () => {
    const run = await verifier.verify({ command: ["echo", "a; echo hacked", "$HOME"], cwd: "/tmp", timeoutMs: 5_000, signal: live() })
    expect(run.code).toBe(0)
    expect(run.output.trim()).toBe("a; echo hacked $HOME")
  })
  test("a long output keeps its 16k tail on a clean surrogate boundary", async () => {
    // The 16k cap cuts this 32k output exactly between an emoji's two UTF-16 halves.
    const script = `process.stdout.write("x".repeat(15999) + "\\u{1F600}" + "z".repeat(15999))`
    const run = await verifier.verify({ command: `bun -e '${script}'`, cwd: "/tmp", timeoutMs: 10_000, signal: live() })
    expect(run.code).toBe(0)
    expect(run.output).toBe("z".repeat(15999))
  })
  test("a failing command keeps its exit code and reads stderr too", async () => {
    const run = await verifier.verify({ command: "echo boom >&2; exit 3", cwd: "/tmp", timeoutMs: 5_000, signal: live() })
    expect(run.code).toBe(3)
    expect(run.timedOut).toBe(false)
    expect(run.output).toContain("boom")
  })
  test("the budget is enforced even when the command leaves a child holding stdout", async () => {
    // The shell is not the only process in the tree: `sleep` inherits the pipe. Killing only the shell
    // left the drain waiting for a child that no longer had an owner (measured: 200ms budget, 3003ms wait).
    const started = Date.now()
    const run = await verifier.verify({ command: "sleep 3; echo late", cwd: "/tmp", timeoutMs: 200, signal: live() })
    expect(run.timedOut).toBe(true)
    expect(Date.now() - started).toBeLessThan(1_500)
  })
  test("the window is a silence window, not a wall clock: steady output keeps a long run alive", async () => {
    // Total runtime (~1s) exceeds the 400ms window several times over, but no gap between chunks does:
    // a progressing command must not be cut off mid-run the way a fixed wall clock cut it.
    const run = await verifier.verify({
      command: "for i in 1 2 3 4 5; do echo tick$i; sleep 0.2; done; echo done",
      cwd: "/tmp",
      timeoutMs: 400,
      signal: live(),
    })
    expect(run.code).toBe(0)
    expect(run.timedOut).toBe(false)
    expect(run.output).toContain("done")
  })
  test("timeoutMs 0 disables the window and waits for exit", async () => {
    const run = await verifier.verify({ command: "sleep 0.3; echo late", cwd: "/tmp", timeoutMs: 0, signal: live() })
    expect(run.code).toBe(0)
    expect(run.timedOut).toBe(false)
    expect(run.output).toContain("late")
  })
  test("a beyond-timer-range timeoutMs clamps instead of firing the silence window at spawn", async () => {
    // Above 2^31-1 a timer overflows (Bun fires it in ~1ms), so a huge window must clamp to the max timer delay, not kill the command instantly.
    const run = await verifier.verify({ command: "sleep 0.3; echo late", cwd: "/tmp", timeoutMs: Number.MAX_SAFE_INTEGER, signal: live() })
    expect(run.code).toBe(0)
    expect(run.timedOut).toBe(false)
    expect(run.output).toContain("late")
  })
  test("a signal already aborted at the spawn kills the command instead of running it to completion", async () => {
    // An already-aborted signal never fires its listener, so arming only the listener ran the command anyway.
    const controller = new AbortController()
    controller.abort()
    const started = Date.now()
    await verifier.verify({ command: "sleep 3; echo late", cwd: "/tmp", timeoutMs: 10_000, signal: controller.signal })
    expect(Date.now() - started).toBeLessThan(1_500)
  })
})
