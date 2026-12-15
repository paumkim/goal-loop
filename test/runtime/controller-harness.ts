/**
 * Shared fixtures for the surviving runtime suites.
 *
 * The goal controller, its store and the evaluator harness that this file used to build are gone
 * with the server goal runtime. What remains is the small surface the surviving tests still use:
 * a session id, a silent logger, the compaction-notice factory, and the absence probe that the
 * retirement guards assert with.
 */
import { expect } from "bun:test"
import type { Notice } from "../../src/core/foundation/types.ts"
import { AutoCompactor } from "../../src/runtime/compactor.ts"

export const SID = "ses_1"

export const silentLog = { info() {}, warn() {}, error() {} }

export const testCompactor = (notices: Notice[]) =>
  new AutoCompactor({
    emitter: { notice: (notice) => void notices.push(notice) },
    log: silentLog,
  })

/**
 * Assert that a module retired with the goal runtime can no longer be imported. The specifier is
 * held in a variable so neither the bundler nor the type checker resolves it at build time: the
 * check is the runtime resolution itself, so restoring the module turns the guard red.
 */
export async function retired(specifier: string): Promise<void> {
  await expect(import(specifier)).rejects.toThrow()
}
