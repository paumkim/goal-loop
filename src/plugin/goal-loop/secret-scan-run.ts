/**
 * The secret scan a mutating tool call runs before it touches the tree.
 *
 * Split from the pre-flight state machine so the wiring is testable on its own: the
 * scanner's exit status and stderr map to `clean`, `findings` or `unscannable`, and any
 * stderr the scanner does not own rejects instead of passing as clean. A rejection is
 * what keeps an unreadable scanner from reading as an all-clear.
 *
 * Why it is its own module: the mapping used to sit inside the `execFile` callback of
 * `security-preflight.ts`, where no test could reach it, so a reworded scanner marker or a
 * fall-through to clean would have gone unnoticed. Only injected doubles were covered.
 */
import { execFile } from "node:child_process"
import { join } from "node:path"

const SCANNER = join(import.meta.dir, "..", "..", "..", "script", "gate", "secret-scan.ts")

/** Scanner outcome: clean, credential shapes present, or the tree cannot be scanned at all. */
export type SecretScanOutcome = "clean" | "findings" | "unscannable"

/** The scanner prints this when it reports credential shapes. */
export const FINDINGS_MARKER = "potential secret"
/** The scanner prints this when the root has no tracked tree to scan. */
export const UNSCANNABLE_MARKER = "git ls-files failed"

/**
 * Map the scanner's stderr to an outcome, or undefined for a stderr it does not own.
 * `unscannable` is a pass by design: nothing tracked means nothing can leak into a commit.
 */
export function classifyScannerFailure(stderr: string): SecretScanOutcome | undefined {
  if (stderr.includes(FINDINGS_MARKER)) return "findings"
  if (stderr.includes(UNSCANNABLE_MARKER)) return "unscannable"
  return undefined
}

/** Run the tracked-tree secret scan against `root`; rejects when the scanner failed. */
export function runSecretScan(root: string): Promise<SecretScanOutcome> {
  return new Promise((resolve, reject) => {
    execFile("bun", [SCANNER, "--root", root], { timeout: 30_000, maxBuffer: 64 * 1024 }, (error, _stdout, stderr) => {
      if (!error) return resolve("clean")
      const outcome = classifyScannerFailure(String(stderr ?? ""))
      if (outcome === undefined) return reject(new Error("security-preflight: secret scan failed"))
      resolve(outcome)
    })
  })
}
