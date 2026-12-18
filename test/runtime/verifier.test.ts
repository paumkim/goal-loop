/**
 * Retirement guard: this file pinned createVerifier, the verification gate's shell runner: exit codes, output tailing, the silence window, timeout clamping and abort handling. The verifier is no longer part of the plugin facade.
 *
 * The server goal runtime was retired when /goal became the host's native command; the plugin keeps the work loop's background and event plumbing, compaction notices, messaging, session reports and the work RPC.
 */
import { describe, expect, test } from "bun:test"
import { retired } from "./controller-harness.ts"

describe("verifier is retired", () => {
  test("the retired modules cannot be imported back", async () => {
    await retired("../../src/runtime/controller/verify.ts")
  })

  test("the verifier is no longer exported from the plugin facade", async () => {
    const facade = await import("../../src/index.ts")
    expect(Object.keys(facade)).not.toContain("createVerifier")
  })
})
