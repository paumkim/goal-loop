import { execFile } from "node:child_process"
import { join } from "node:path"

const SCANNER = join(import.meta.dir, "..", "..", "..", "script", "gate", "secret-scan.ts")
const SCAN_FAILED = "security-preflight: secret scan failed"

export interface SecurityPreflight {
  assert(sessionID: string, root: string): Promise<void>
  clear(sessionID?: string): void
}

export type SecurityPreflightRun = (root: string) => Promise<void>

const runSecretScan: SecurityPreflightRun = (root) => new Promise((resolve, reject) => {
  execFile("bun", [SCANNER, "--root", root], { timeout: 30_000, maxBuffer: 64 * 1024 }, (error) => {
    if (error) reject(new Error(SCAN_FAILED))
    else resolve()
  })
})

export function createSecurityPreflight(run: SecurityPreflightRun = runSecretScan): SecurityPreflight {
  const cleanRoots = new Map<string, string>()
  // Only the latest scan may update the cache; prompt clears invalidate scans already in flight.
  const sessionGenerations = new Map<string, number>()
  let globalGeneration = 0
  return {
    async assert(sessionID, root) {
      // Prompt hooks clear this entry; reuse avoids rescanning the whole repo for every tool in one turn.
      if (cleanRoots.get(sessionID) === root) return
      const sessionGeneration = (sessionGenerations.get(sessionID) ?? 0) + 1
      sessionGenerations.set(sessionID, sessionGeneration)
      const globalAtStart = globalGeneration
      try {
        await run(root)
      } catch {
        if (sessionGenerations.get(sessionID) === sessionGeneration && globalGeneration === globalAtStart) {
          cleanRoots.delete(sessionID)
        }
        throw new Error(SCAN_FAILED)
      }
      if (sessionGenerations.get(sessionID) === sessionGeneration && globalGeneration === globalAtStart) {
        cleanRoots.set(sessionID, root)
      }
    },
    clear(sessionID) {
      if (sessionID === undefined) {
        cleanRoots.clear()
        globalGeneration++
        return
      }
      cleanRoots.delete(sessionID)
      sessionGenerations.set(sessionID, (sessionGenerations.get(sessionID) ?? 0) + 1)
    },
  }
}
