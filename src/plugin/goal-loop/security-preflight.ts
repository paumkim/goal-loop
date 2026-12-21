import { execFile } from "node:child_process"
import { join } from "node:path"

const SCANNER = join(import.meta.dir, "..", "..", "..", "script", "gate", "secret-scan.ts")
const SCAN_FAILED = "security-preflight: secret scan failed"
export const SECRET_SCAN_FINDINGS_MESSAGE = "security-preflight: credential shapes found in tracked files; rotate/remove them before mutating work (read-only inspection stays open)"
const FINDINGS = SECRET_SCAN_FINDINGS_MESSAGE

export interface SecurityPreflight {
  assert(sessionID: string, root: string): Promise<void>
  clear(sessionID?: string): void
}

/** Scanner outcome: clean, credential shapes present, or the tree cannot be scanned at all. */
export type SecretScanOutcome = "clean" | "findings" | "unscannable"

/** A void result reads as clean, keeping simple test doubles assignable. */
export type SecurityPreflightRun = (root: string) => Promise<SecretScanOutcome | void>

const runSecretScan = (root: string): Promise<SecretScanOutcome> => new Promise((resolve, reject) => {
  execFile("bun", [SCANNER, "--root", root], { timeout: 30_000, maxBuffer: 64 * 1024 }, (error, _stdout, stderr) => {
    if (!error) return resolve("clean")
    const text = String(stderr ?? "")
    // The scanner's own two exit-1 shapes: findings it printed, or a root with no tracked
    // tree to scan (non-git): nothing tracked means nothing can leak into a commit.
    if (text.includes("potential secret")) return resolve("findings")
    if (text.includes("git ls-files failed")) return resolve("unscannable")
    reject(new Error(SCAN_FAILED))
  })
})

export function createSecurityPreflight(run: SecurityPreflightRun = runSecretScan): SecurityPreflight {
  const outcomes = new Map<string, { readonly root: string; readonly outcome: SecretScanOutcome }>()
  // Only the latest scan may update the cache; prompt clears invalidate scans already in flight.
  const sessionGenerations = new Map<string, number>()
  let globalGeneration = 0
  return {
    async assert(sessionID, root) {
      const cached = outcomes.get(sessionID)
      if (cached?.root === root && cached.outcome === "findings") throw new Error(FINDINGS)
      if (cached?.root === root) return
      const sessionGeneration = (sessionGenerations.get(sessionID) ?? 0) + 1
      sessionGenerations.set(sessionID, sessionGeneration)
      const globalAtStart = globalGeneration
      let outcome: SecretScanOutcome
      try {
        outcome = (await run(root)) ?? "clean"
      } catch {
        if (sessionGenerations.get(sessionID) === sessionGeneration && globalGeneration === globalAtStart) {
          outcomes.delete(sessionID)
        }
        throw new Error(SCAN_FAILED)
      }
      if (sessionGenerations.get(sessionID) === sessionGeneration && globalGeneration === globalAtStart) {
        outcomes.set(sessionID, { root, outcome })
      }
      if (outcome === "findings") throw new Error(FINDINGS)
    },
    clear(sessionID) {
      if (sessionID === undefined) {
        outcomes.clear()
        globalGeneration++
        return
      }
      outcomes.delete(sessionID)
      sessionGenerations.set(sessionID, (sessionGenerations.get(sessionID) ?? 0) + 1)
    },
  }
}
