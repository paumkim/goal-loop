/**
 * Automatic room registration for a freshly claimed coordinator lease.
 *
 * The coordinator owns its state file behind a mutex; the plugin must never write that JSON itself.
 * This helper calls the coordinator's own `identify` command with the session id the host gave us, so
 * `coordinator peers` can message the agent without the agent remembering a separate manual step.
 * The shell runner is injected so the argument contract can be tested without spawning a process.
 */

export interface IdentifySpawn {
  (argv: string[], options: { cwd: string; stdout: "ignore"; stderr: "ignore"; env: NodeJS.ProcessEnv }): {
    exited: Promise<number>
  }
}

/** The exact argv the coordinator's `identify <session> --slug <slug>` contract expects. */
export function identifyArgs(sessionID: string, slug: string): string[] {
  return ["identify", sessionID, "--slug", slug]
}

/** Run one automatic identify; returns the exit code, or throws when the runner cannot start. */
export async function registerSessionOnLease(
  bin: string,
  cwd: string,
  sessionID: string,
  slug: string,
  spawn: IdentifySpawn = (argv, options) => Bun.spawn(argv, options),
): Promise<number> {
  const child = spawn([bin, ...identifyArgs(sessionID, slug)], {
    cwd,
    stdout: "ignore",
    stderr: "ignore",
    env: process.env,
  })
  return child.exited
}
