#!/usr/bin/env bun
/**
 * check-runner: `bun run check` with the proven read-only gates overlapped.
 *
 * The original sequential chain ran strictly one after another. Measured on
 * this tree, the scan gates each finish in under a second; the wall time is
 * check:spec, which re-runs the full test suite and accounted for ~183s of
 * the ~207s chain. So the runner keeps the gates that must stay serial
 * serial, and starts check:spec first in a bounded parallel batch so the
 * typecheck, the per-package test suites, and the scan gates finish inside
 * its runtime instead of before it.
 *
 * Classification (the evidence is each gate's own header):
 *   serial — check:dist builds into a temp dir under dist/ (a writer, however
 *     carefully it cleans up); check:tui executes the TUI entry in-process;
 *     check:invariant reads the working-tree status, so it runs before
 *     anything that spawns test suites; check:harness-compatibility runs
 *     bounded provider version probes.
 *   parallel — read-only in check mode: typecheck (`tsc --noEmit`), the four
 *     per-package suites (separate dirs, own temp dirs), check:shell
 *     (`bash -n` only), docs:check ("Never writes anything" — the writes in
 *     docs-watch belong to its once/watch modes, which this gate does not
 *     invoke), check:secrets / check:src-reads / check:bloat / check:prompt /
 *     check:codequality / check:wiring (tracked-tree scans), check:version
 *     (writes only on the release:prepare path, never in check mode),
 *     check:spec ("It never writes anything"; npm pack --dry-run plus a bun
 *     test run in temp dirs), check:advancement (coordinator tests in temp
 *     state dirs).
 *
 * Failure semantics: serial gates stream live and stop the run at the first
 * failure, exactly like the chain. Parallel gates run to completion (a
 * parallel batch cannot un-run), each failing gate's captured output is
 * re-printed verbatim in chain order, a passing batch collapses to one
 * summary line, and the exit code is the first failing gate's code in chain
 * order — the code the chain would have reported. That run-to-completion
 * difference is the one deliberate deviation.
 *
 * Pure helpers (plan, start order, exit-code selection) are exported for
 * unit tests; spawning lives in runCheckChain(), which main() calls only
 * when executed directly.
 */
import { spawn, spawnSync } from "node:child_process"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runVerification } from "../../src/plugin/goal-loop/verification-runner.ts"

/** The full gate chain, in chain order. */
export const CHECK_ORDER: readonly string[] = [
  "typecheck",
  "test:harness",
  "test:local-context",
  "test:repo-map",
  "check:shell",
  "check:dist",
  "check:tui",
  "docs:check",
  "check:invariant",
  "check:harness-compatibility",
  "check:secrets",
  "check:src-reads",
  "check:bloat",
  "check:prompt",
  "check:codequality",
  "check:version",
  "check:spec",
  "check:wiring",
  "check:advancement",
]

/** Steps that stay serial, in chain order. See the classification above. */
export const SERIAL_GATES: readonly string[] = ["check:dist", "check:tui", "check:invariant", "check:harness-compatibility"]

/** Steps that run in the bounded parallel batch, in chain (declared) order. */
export const PARALLEL_GATES: readonly string[] = CHECK_ORDER.filter((name) => !SERIAL_GATES.includes(name))

/** Max parallel children. check:spec's test run wants the cores; the rest are seconds-scale. */
export const CONCURRENCY = 4

/** The long pole starts first so the batch's wall time is its wall time, not its queue delay. */
export const startOrder = (declared: readonly string[]): string[] => [
  ...(declared.includes("check:spec") ? ["check:spec"] : []),
  ...declared.filter((name) => name !== "check:spec"),
]

export interface GateResult {
  readonly name: string
  /** Exit code, or null when the child died on a signal (reported as 1). */
  readonly code: number | null
}

/** Exit code of the first failing gate in declared order, or null when all pass. */
export function firstFailureCode(results: readonly GateResult[], declared: readonly string[]): number | null {
  for (const name of declared) {
    const result = results.find((r) => r.name === name)
    if (result && result.code !== 0) return result.code ?? 1
  }
  return null
}

export interface Captured {
  readonly stdout: string
  readonly stderr: string
}

/** One ordered write; the batch report ends with a one-line pass summary. */
export interface GateChunk {
  readonly stream: "stdout" | "stderr"
  readonly text: string
}

/**
 * Only failing gates keep their output, in declared order and with stdout before stderr per
 * gate, so a failure's text is byte-identical to the old verbatim re-print while a green
 * batch costs one line. Gates that never produced a result are not counted.
 */
export const gateReport = (
  results: readonly GateResult[],
  capturedByName: ReadonlyMap<string, Captured>,
  declared: readonly string[],
): GateChunk[] => {
  const chunks: GateChunk[] = []
  let reported = 0
  let failed = 0
  for (const name of declared) {
    const captured = capturedByName.get(name)
    if (captured === undefined) continue
    reported += 1
    if (results.find((result) => result.name === name)?.code === 0) continue
    failed += 1
    if (captured.stdout) chunks.push({ stream: "stdout", text: captured.stdout })
    if (captured.stderr) chunks.push({ stream: "stderr", text: captured.stderr })
  }
  chunks.push({ stream: "stdout", text: `parallel gates: ${reported - failed}/${reported} passed\n` })
  return chunks
}

function runCaptured(name: string, root: string): Promise<{ result: GateResult; captured: Captured }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["run", name], { cwd: root })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on("error", (error) => resolve({ result: { name, code: 1 }, captured: { stdout, stderr: `${stderr}${error.message}\n` } }))
    child.on("close", (code) => resolve({ result: { name, code }, captured: { stdout, stderr } }))
  })
}

async function runParallelBatch(root: string): Promise<number | null> {
  const capturedByName = new Map<string, Captured>()
  const results: GateResult[] = []
  const queue = startOrder(PARALLEL_GATES)
  const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    for (;;) {
      const name = queue.shift()
      if (name === undefined) return
      const { result, captured } = await runCaptured(name, root)
      results.push(result)
      capturedByName.set(name, captured)
    }
  })
  await Promise.all(workers)
  for (const chunk of gateReport(results, capturedByName, PARALLEL_GATES)) {
    if (chunk.stream === "stdout") process.stdout.write(chunk.text)
    else process.stderr.write(chunk.text)
  }
  return firstFailureCode(results, PARALLEL_GATES)
}

/** Run the existing gate chain without adding verification or changing its output. */
export async function runCheckChain(root: string): Promise<number | null> {
  for (const name of SERIAL_GATES) {
    const child = spawnSync(process.execPath, ["run", name], { cwd: root, stdio: "inherit" })
    if (child.status !== 0) return child.status ?? 1
  }
  return runParallelBatch(root)
}

async function runVerifiedCheckChain(root: string): Promise<void> {
  try {
    const state = await runVerification({ root, runChecks: (directory) => runCheckChain(directory) })
    if (state.status === "verified") {
      process.stdout.write(`verification: verified ${state.lastVerifiedDiffHash ?? ""}\n`)
      return
    }

    process.stderr.write(`verification: ${state.status}\n`)
    if (state.lastReport !== null) {
      process.stderr.write(`${JSON.stringify(state.lastReport, null, 2)}\n`)
    } else {
      process.stderr.write("verification: no verified diff was established\n")
    }
    process.exitCode = 1
  } catch (error) {
    process.stderr.write(`verification: failed closed: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}

function main(): void {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
  if (process.argv.includes("--verify")) {
    void runVerifiedCheckChain(root)
    return
  }
  void runCheckChain(root).then((code) => {
    if (code !== null) process.exit(code)
  })
}

if (import.meta.main) main()
